// The model proposes pixels, never a replacement room. Only the interior
// of the bedding polygon on this exact frame can receive them.
import { codexImage } from './hermes-native-assistant.js';

export function bedPolygon(points) {
  if (!Array.isArray(points) || points.length < 3 || points.length > 24 ||
      !points.every(p => Array.isArray(p) && p.length === 2 &&
        p.every(v => Number.isInteger(v) && v >= 0 && v <= 1000))) return false;
  let twiceArea = 0;
  for (const [i, [x,y]] of points.entries()) {
    const [u,v] = points[(i + 1) % points.length];
    twiceArea += x*v - y*u;
  }
  return Math.abs(twiceArea) >= 30000 && Math.abs(twiceArea) <= 840000;
}

export async function blendBed(original, { polygon, png }) {
  if (!bedPolygon(polygon)) throw Error('bed_mask');
  const result = codexImage(png);
  if (result.width * result.height > 4_000_000) throw Error('bed_size');
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const source = await loadImage(original);
  const { width: w, height: h } = source;
  if (Math.abs(result.width * h / (result.height * w) - 1) > 0.065) throw Error('bed_aspect');
  const canvas = createCanvas(w,h), edit = createCanvas(w,h);
  try {
    const ctx = canvas.getContext('2d'), other = edit.getContext('2d');
    ctx.drawImage(source,0,0);
    other.drawImage(await loadImage(result.data),0,0,w,h);
    const pixels = canvas.data(), candidate = edit.data();
    // Reject a different room, moved furniture, major reframing or a very
    // different fabric. Keep the camera and all pixels outside the mask.
    let error = 0, bad = 0, samples = 0;
    for (let i=0; i<pixels.length; i+=4*13) {
      const d = (Math.abs(pixels[i]-candidate[i]) + Math.abs(pixels[i+1]-candidate[i+1]) +
        Math.abs(pixels[i+2]-candidate[i+2])) / 3;
      error += d;
      if (d > 48) bad++;
      samples++;
    }
    if (error > samples*21 || bad > samples*0.13) throw Error('bed_mismatch');
    // Scanline fill, soft edge on all sides by eroding the binary mask.
    const mask = new Uint8Array(w*h);
    let covered = 0;
    for (let y=0; y<h; y++) {
      const v = (y+0.5)*1000/h, cuts = [];
      for (const [i,[x1,y1]] of polygon.entries()) {
        const [x2,y2] = polygon[(i+1)%polygon.length];
        if ((y1 > v) !== (y2 > v)) cuts.push(Math.round((x1+(v-y1)*(x2-x1)/(y2-y1))*w/1000));
      }
      cuts.sort((a,b)=>a-b);
      for (let n=0; n<cuts.length; n+=2) {
        mask.fill(1,y*w+cuts[n],y*w+cuts[n+1]);
        covered += cuts[n+1]-cuts[n];
      }
    }
    if (covered < w*h*0.015 || covered > w*h*0.42) throw Error('bed_area');
    let localError=0, changed=0;
    const feather = Math.max(2,Math.round(Math.min(w,h)*0.012));
    for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
      const pos=y*w+x;
      if (!mask[pos]) continue;
      let r=1;
      while (r<=feather && x>=r && x+r<w && y>=r && y+r<h &&
             mask[pos-r] && mask[pos+r] && mask[pos-w*r] && mask[pos+w*r]) r++;
      const alpha = (r-1)/feather;
      for (let k=pos*4; k<pos*4+3; k++) {
        const delta = candidate[k]-pixels[k];
        localError += Math.abs(delta);
        if (alpha && Math.abs(delta)>3) changed++;
        pixels[k] = Math.round(pixels[k]+alpha*delta);
      }
    }
    if (localError > 3*covered*40 || changed < covered*0.1) throw Error('bed_difference');
    return await canvas.encode('jpeg', 95);
  } finally {
    canvas.width = edit.width = 1;
  }
}
