// The stage's layout: how many columns show every screen as large as it can be.
//
// Tiles share one cell size and fill the stage; each screen keeps its own shape inside its
// cell. For every column count the screens' drawn sizes are worked out, and the count that
// draws them largest wins: first by the smallest screen (nobody's screen is sacrificed for
// another's), then by the total.

export const DEFAULT_ASPECT = 16 / 9;

// The size a picture of `aspect` (width over height) is drawn at inside a cell.
export const contain = (aspect, width, height) => {
	const shape = aspect > 0 && Number.isFinite(aspect) ? aspect : DEFAULT_ASPECT;
	const drawn = Math.min(width, height * shape);
	return {width: drawn, height: drawn / shape};
};

// The best grid for screens of `aspects` in a `width` by `height` stage with `gap` between
// cells: {columns, rows, width, height}, the last two a cell's size in CSS pixels.
export const bestGrid = (aspects, width, height, gap = 0) => {
	const count = aspects.length;
	let best = {columns: 1, rows: 1, width: 0, height: 0}, bestSmall = -1, bestTotal = -1;
	if (!count || !(width > 0) || !(height > 0)) return best;
	for (let columns = 1; columns <= count; columns++) {
		const rows = Math.ceil(count / columns);
		// More columns for the same number of rows would only narrow the cells.
		if (columns > 1 && Math.ceil(count / (columns - 1)) === rows) continue;
		const cellWidth = (width - gap * (columns - 1)) / columns;
		const cellHeight = (height - gap * (rows - 1)) / rows;
		if (cellWidth <= 0 || cellHeight <= 0) continue;
		let small = Infinity, total = 0;
		for (const aspect of aspects) {
			const drawn = contain(aspect, cellWidth, cellHeight);
			const area = drawn.width * drawn.height;
			small = Math.min(small, area);
			total += area;
		}
		if (small > bestSmall + 1e-6 || (Math.abs(small - bestSmall) <= 1e-6 && total > bestTotal)) {
			best = {columns, rows, width: cellWidth, height: cellHeight};
			bestSmall = small;
			bestTotal = total;
		}
	}
	return best;
};
