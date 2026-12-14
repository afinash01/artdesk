// Sets the ArtDesk icon and version info on ArtDesk.exe (pure JS, works on any build machine).
const path = require('path');
const fs = require('fs');
module.exports = async (ctx) => {
  if (ctx.electronPlatformName !== 'win32') return;
  const ResEdit = await import('resedit');
  const R = ResEdit.default || ResEdit;
  const exe = path.join(ctx.appOutDir, ctx.packager.appInfo.productFilename + '.exe');
  const version = ctx.packager.appInfo.version;
  const data = fs.readFileSync(exe);
  const ne = R.NtExecutable.from(data, { ignoreCert: true });
  const res = R.NtExecutableResource.from(ne);
  const ico = R.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'build', 'icon.ico')));
  const groups = R.Resource.IconGroupEntry.fromEntries(res.entries);
  const id = groups.length ? groups[0].id : 1;
  const lang = groups.length ? groups[0].lang : 1033;
  R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, id, lang, ico.icons.map((i) => i.data));
  const vi = R.Resource.VersionInfo.fromEntries(res.entries)[0] || R.Resource.VersionInfo.createEmpty();
  const [a, b, c] = version.split('.').map(Number);
  vi.setFileVersion(a, b, c, 0, 1033); vi.setProductVersion(a, b, c, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, { FileDescription: 'ArtDesk', ProductName: 'ArtDesk', CompanyName: 'ArtDesk', OriginalFilename: 'ArtDesk.exe', InternalName: 'ArtDesk' });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(ne);
  fs.writeFileSync(exe, Buffer.from(ne.generate()));
};
