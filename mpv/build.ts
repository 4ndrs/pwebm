// Include the license when the script is downloaded on its own.
const license = await Bun.file("LICENSE").text();
const script = await Bun.file("dist/helper.js").text();
await Bun.write(
  "../pwebm-helper.js",
  `// Generated from mpv/src by bun run build:helper.\n/*\n${license}*/\n${script}`,
);
