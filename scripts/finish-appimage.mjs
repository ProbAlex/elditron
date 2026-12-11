// Run after electron-builder. Writes the update address into the AppImage (Gear Lever and
// AppImageUpdate read it from the .upd_info section) and makes the matching .zsync file.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';

const file = 'dist/Elditron.AppImage';
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const repo = process.env.GITHUB_REPOSITORY
  || /github\.com[/:]([^/]+\/[^/.]+)/.exec(pkg.repository?.url ?? pkg.repository ?? '')?.[1];

if (!repo) {
  console.log('No GitHub repository known, so this build will not offer updates.');
} else {
  const [owner, name] = repo.split('/');
  const info = Buffer.from(`gh-releases-zsync|${owner}|${name}|latest|Elditron.AppImage.zsync`);

  // Find the .upd_info section in the ELF64 runtime at the start of the AppImage.
  const elf = readFileSync(file);
  const table = Number(elf.readBigUInt64LE(0x28));
  const entrySize = elf.readUInt16LE(0x3a);
  const count = elf.readUInt16LE(0x3c);
  const header = (i) => table + i * entrySize;
  const offsetOf = (i) => Number(elf.readBigUInt64LE(header(i) + 0x18));
  const names = offsetOf(elf.readUInt16LE(0x3e));
  const nameOf = (i) => {
    const at = names + elf.readUInt32LE(header(i));
    return elf.toString('latin1', at, elf.indexOf(0, at));
  };
  const section = [...Array(count).keys()].find((i) => nameOf(i) === '.upd_info');
  if (section === undefined) throw new Error('The AppImage has no .upd_info section.');
  const size = Number(elf.readBigUInt64LE(header(section) + 0x20));
  if (info.length >= size) throw new Error('The update address is too long.');

  const padded = Buffer.alloc(size);
  info.copy(padded);
  const fd = openSync(file, 'r+');
  writeSync(fd, padded, 0, size, offsetOf(section));
  closeSync(fd);

  execFileSync('zsyncmake', ['-u', 'Elditron.AppImage', '-o', 'Elditron.AppImage.zsync', 'Elditron.AppImage'],
    { cwd: 'dist', stdio: 'inherit' });

  // Gear Lever decides whether there is an update from the SHA-1 header. Newer zsyncmake
  // versions leave it out, which would silently turn updates off.
  const control = readFileSync(`${file}.zsync`);
  const end = control.indexOf('\n\n');
  let head = control.toString('latin1', 0, end);
  if (!/^SHA-1: /m.test(head)) {
    const sha1 = createHash('sha1').update(readFileSync(file)).digest('hex');
    head = head.replace(/^Safe: (.*)$/m, 'Safe: $1,SHA-1').replace(/^URL: /m, `SHA-1: ${sha1}\nURL: `);
    writeFileSync(`${file}.zsync`, Buffer.concat([Buffer.from(head, 'latin1'), control.subarray(end)]));
  }
  console.log(`Update address set for ${repo}.`);
}
