// Ticks the page 20 times a second. A hidden page's own timers slow to once a second or less,
// and the person sharing a window is usually looking at that window, not at this page; a
// worker's timer keeps its pace, so the share keeps answering viewers.
setInterval(() => postMessage(0), 50);
