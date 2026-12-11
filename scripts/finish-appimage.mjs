// Run after electron-builder. Writes the update address into the AppImage (Gear Lever and
// AppImageUpdate read it from the .upd_info section) and makes the matching .zsync file.
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';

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
  console.log(`Update address set for ${repo}.`);
}
