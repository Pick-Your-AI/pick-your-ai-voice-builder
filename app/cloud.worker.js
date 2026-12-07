// The opening cloud's worker (cloud.js, createCloud): it owns the OffscreenCanvas, the WebGL2
// context, the points and the draw loop, so the page's own thread never waits on the GPU, the
// shader compiler or the point generation.
import { cloudEngine } from './cloud.js';

let handle = null;
self.onmessage = ({ data }) => {
  if (data.type === 'init') handle = cloudEngine(data.canvas, data, (m) => self.postMessage(m));
  else handle?.(data);
};
