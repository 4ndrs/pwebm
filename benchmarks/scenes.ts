// A flat skyline behind a bouncing, outlined sprite. Pan across the rooftops
// and increase the sprite speed for the high-motion version.
export function skyline(fast: boolean) {
  const layers = ["color=c=0x9bd9ea:s=1280x360:r=12:d=8"];
  for (let i = 0; i < 32; i++) {
    const x = i * 40;
    const y = 100 + (i * 73) % 140;
    const wall = ["0x334161", "0x565780", "0x436784"][i % 3];
    layers.push(`drawbox=x=${x}:y=${y}:w=39:h=270:c=${wall}:t=fill`);
    layers.push(`drawbox=x=${x + 6}:y=${y + 10}:w=25:h=12:c=0xffd48a:t=fill`);
  }
  const speed = fast ? 5 : 1;
  return layers.join(",") + `,crop=640:360:x='${fast ? "80*t" : "0"}':y=0[city];` +
    "color=c=0x211c38:s=64x64:r=12:d=8,drawbox=x=4:y=4:w=56:h=56:c=0xff805c:t=fill," +
    "drawbox=x=38:y=12:w=14:h=14:c=white:t=fill[sprite];" +
    `[city][sprite]overlay=x='288+274*sin(${speed}*t)':y='220-200*abs(sin(${speed}*t))'`;
}

export const captions = `1
00:00:00,500 --> 00:00:03,500
Follow the rooftops.

2
00:00:04,000 --> 00:00:07,500
Look out below!
`;
