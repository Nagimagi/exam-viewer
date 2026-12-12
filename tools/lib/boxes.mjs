/**
 * Detect bordered boxes (dropdown lists, option tiles, fill-in slots) in a
 * screenshot-style figure. Everything inside a box belongs to that box, which
 * is much more reliable than clustering OCR lines by position.
 */

export function darkMask(image, threshold = 150) {
  const { width, height, data } = image;
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; p < width * height; p += 1, i += 3) {
    const luminance = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    mask[p] = luminance < threshold ? 1 : 0;
  }
  return mask;
}

function horizontalRuns(mask, width, height, minLength) {
  const runs = [];
  for (let y = 0; y < height; y += 1) {
    let start = -1;
    for (let x = 0; x <= width; x += 1) {
      const on = x < width && mask[y * width + x];
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        if (x - start >= minLength) runs.push({ y, x0: start, x1: x - 1 });
        start = -1;
      }
    }
  }
  return runs;
}

function verticalRuns(mask, width, height, minLength) {
  const runs = [];
  for (let x = 0; x < width; x += 1) {
    let start = -1;
    for (let y = 0; y <= height; y += 1) {
      const on = y < height && mask[y * width + x];
      if (on && start < 0) start = y;
      if (!on && start >= 0) {
        if (y - start >= minLength) runs.push({ x, y0: start, y1: y - 1 });
        start = -1;
      }
    }
  }
  return runs;
}

/**
 * Rectangles formed by two horizontal borders plus vertical borders at both
 * ends. Returns `{ x0, y0, x1, y1 }` in reading order (top to bottom).
 */
export function findRectangles(image, {
  threshold = 150,
  minWidth = 45,
  minHeight = 14,
  maxHeight = 400,
  tolerance = 3,
} = {}) {
  const { width, height } = image;
  const mask = darkMask(image, threshold);
  const horizontals = horizontalRuns(mask, width, height, Math.max(20, minWidth));
  const verticals = verticalRuns(mask, width, height, Math.max(10, minHeight));

  const byY = new Map();
  for (const run of horizontals) {
    if (!byY.has(run.y)) byY.set(run.y, []);
    byY.get(run.y).push(run);
  }
  const rows = [...byY.keys()].sort((a, b) => a - b);

  const hasVertical = (x, from, to) => verticals.some((v) => Math.abs(v.x - x) <= tolerance
    && v.y0 <= from + tolerance && v.y1 >= to - tolerance);

  const rectangles = [];
  for (let i = 0; i < rows.length; i += 1) {
    for (const top of byY.get(rows[i])) {
      for (let j = i + 1; j < rows.length; j += 1) {
        const height0 = rows[j] - top.y;
        if (height0 > maxHeight) break;
        if (height0 < minHeight) continue;
        for (const bottom of byY.get(rows[j])) {
          if (Math.abs(bottom.x0 - top.x0) > tolerance) continue;
          if (Math.abs(bottom.x1 - top.x1) > tolerance) continue;
          if (bottom.x1 - bottom.x0 < minWidth) continue;
          if (!hasVertical(top.x0, top.y, bottom.y)) continue;
          if (!hasVertical(top.x1, top.y, bottom.y)) continue;
          rectangles.push({ x0: top.x0, y0: top.y, x1: top.x1, y1: bottom.y });
        }
      }
    }
  }

  // Keep the smallest rectangle covering any given area; drop nested duplicates.
  const unique = [];
  for (const rect of rectangles) {
    const duplicate = unique.some((other) => other.x0 === rect.x0 && other.x1 === rect.x1
      && Math.abs(other.y0 - rect.y0) <= tolerance && Math.abs(other.y1 - rect.y1) <= tolerance);
    if (!duplicate) unique.push(rect);
  }
  return unique.sort((a, b) => (a.y0 - b.y0) || (a.x0 - b.x0));
}

export function insideRect(box, rect, margin = 2) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return cx > rect.x0 + margin && cx < rect.x1 - margin && cy > rect.y0 - margin && cy < rect.y1 + margin;
}

/**
 * Group rectangles that belong to the same widget.
 *
 * Dropdown lists produce nested borders (outer box plus one line per row), so
 * rectangles that share a column are merged into one tall box. Small boxes are
 * returned separately: in drag-and-drop figures they are the option tiles.
 */
export function groupBoxes(rectangles, { columnTolerance = 8, listMinHeight = 40, maxVerticalGap = 8 } = {}) {
  const lists = [];
  for (const rect of rectangles) {
    if (rect.y1 - rect.y0 < listMinHeight) continue;
    const column = lists.find((c) => Math.abs(c.x0 - rect.x0) <= columnTolerance
      && Math.abs(c.x1 - rect.x1) <= columnTolerance
      && rect.y0 <= c.y1 + maxVerticalGap && rect.y1 >= c.y0 - maxVerticalGap);
    if (column) {
      column.y0 = Math.min(column.y0, rect.y0);
      column.y1 = Math.max(column.y1, rect.y1);
    } else {
      lists.push({ x0: rect.x0, y0: rect.y0, x1: rect.x1, y1: rect.y1 });
    }
  }

  const tiles = rectangles
    .filter((rect) => rect.y1 - rect.y0 < listMinHeight)
    .filter((rect, i, all) => !all.slice(0, i).some((other) => Math.abs(other.x0 - rect.x0) <= 3
      && Math.abs(other.y0 - rect.y0) <= 3 && Math.abs(other.x1 - rect.x1) <= 3 && Math.abs(other.y1 - rect.y1) <= 3));

  return {
    lists: lists.sort((a, b) => (a.y0 - b.y0) || (a.x0 - b.x0)),
    tiles: tiles.sort((a, b) => (a.y0 - b.y0) || (a.x0 - b.x0)),
  };
}

/**
 * Rebuild dropdown option lists from box borders plus OCR lines.
 *
 * Borders often only show up as row separators (or as one highlighted row), so
 * boxes seed a column and the neighbouring OCR lines extend it. A list is a run
 * of lines with the same left edge, tight vertical spacing and no label text.
 */
export function buildListGroups(rectangles, lines, { xTolerance = 12, maxGap = 9, minOptions = 2 } = {}) {
  const boxOf = (line) => {
    const words = line.words || [];
    if (!words.length) return { x: 0, y: 0, w: 0, h: 0 };
    const x0 = Math.min(...words.map((w) => w.x));
    const y0 = Math.min(...words.map((w) => w.y));
    const x1 = Math.max(...words.map((w) => w.x + w.w));
    const y1 = Math.max(...words.map((w) => w.y + w.h));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };

  const lineItems = lines
    .map((line, index) => {
      const box = boxOf(line);
      return { index, text: line.text, x: box.x, y: box.y, h: box.h, w: box.w };
    })
    .filter((item) => item.text && item.h > 0)
    .sort((a, b) => a.y - b.y);

  const seeds = [];
  for (const rect of rectangles) {
    if (rect.x1 - rect.x0 < 40) continue;
    if (rect.y1 - rect.y0 < 12) continue;
    const inside = lineItems.filter((item) => item.x >= rect.x0 - 3 && item.x + item.w <= rect.x1 + 6
      && item.y >= rect.y0 - 4 && item.y + item.h <= rect.y1 + 8);
    if (!inside.length) continue;
    seeds.push({ rect, indexes: new Set(inside.map((item) => item.index)) });
  }
  if (!seeds.length) return [];

  // Merge seeds whose rectangles overlap in both axes.
  const merged = [];
  for (const seed of seeds) {
    const host = merged.find((group) => group.rects.some((rect) => rect.x0 < seed.rect.x1 && rect.x1 > seed.rect.x0
      && rect.y0 < seed.rect.y1 + maxGap && rect.y1 > seed.rect.y0 - maxGap));
    if (host) {
      host.rects.push(seed.rect);
      for (const index of seed.indexes) host.indexes.add(index);
    } else {
      merged.push({ rects: [seed.rect], indexes: new Set(seed.indexes) });
    }
  }

  const groups = [];
  for (const group of merged) {
    const x0 = Math.min(...[...group.indexes].map((i) => lineItems.find((l) => l.index === i).x));
    let members = [...group.indexes].map((i) => lineItems.find((l) => l.index === i)).sort((a, b) => a.y - b.y);

    // Extend up and down while the next line shares the left edge.
    for (;;) {
      const first = members[0];
      const above = lineItems.filter((item) => !group.indexes.has(item.index)
        && item.y + item.h <= first.y + 2
        && first.y - (item.y + item.h) <= maxGap
        && Math.abs(item.x - first.x) <= xTolerance).sort((a, b) => b.y - a.y)[0];
      if (!above) break;
      group.indexes.add(above.index);
      members = [above, ...members];
    }
    for (;;) {
      const last = members[members.length - 1];
      const below = lineItems.filter((item) => !group.indexes.has(item.index)
        && item.y >= last.y + last.h - 2
        && item.y - (last.y + last.h) <= maxGap
        && Math.abs(item.x - last.x) <= xTolerance).sort((a, b) => a.y - b.y)[0];
      if (!below) break;
      group.indexes.add(below.index);
      members = [...members, below];
    }

    if (members.length < minOptions) continue;
    const left = Math.min(...members.map((m) => m.x));
    const right = Math.max(...members.map((m) => m.x + m.w));
    groups.push({
      x: left,
      y: members[0].y,
      x1: right,
      bottom: members[members.length - 1].y + members[members.length - 1].h,
      lines: members.map((m) => m.index),
      options: members.map((m) => m.text),
      x0: left,
    });
  }

  return groups
    .sort((a, b) => a.y - b.y)
    .filter((group, i, all) => !all.slice(0, i).some((other) => other.lines.length === group.lines.length
      && other.lines.every((line, k) => line === group.lines[k])));
}
