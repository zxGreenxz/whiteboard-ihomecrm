// Regenerate an OCR test input with the same layout on the build machine.
import sharp from 'sharp';
const lines = ['CHUYEN KHOAN THANH CONG','1,345,000 VND','10/12/2026 15:03:24',
  'MBBANK','000001234567','NGUYEN VAN AN CHUYEN KHOAN'];
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="820" height="540">' +
  '<rect width="820" height="540" fill="white"/>' +
  lines.map((s,i) => '<text x="48" y="' + (64+80*i) +
    '" font-family="Arial,DejaVu Sans" font-size="34" fill="black">' + s + '</text>').join('') + '</svg>';
process.stdout.write(await sharp(Buffer.from(svg)).png().toBuffer());
