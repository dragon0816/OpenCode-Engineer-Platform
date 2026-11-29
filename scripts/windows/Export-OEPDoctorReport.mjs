import { writeFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Doctor } from '../../apps/adapter/src/runs/doctor.ts';
import { maintenanceReaders, plainPath } from '../../apps/adapter/src/runs/doctor-maintenance.ts';
import { loadProductDocs } from '../../apps/adapter/src/runs/product-docs.ts';

const [dataRoot, output] = process.argv.slice(2);
if (!dataRoot || !output || !isAbsolute(dataRoot) || !isAbsolute(output) || !output.toLowerCase().endsWith('.zip')) {
  console.error('Usage: node Export-OEPDoctorReport.mjs <absolute-data-root> <new-report.zip>');
  process.exitCode = 1;
} else {
  try {
    plainPath(dataRoot);
    plainPath(dirname(output));
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const docs = loadProductDocs(root);
    const doctor = new Doctor();
    maintenanceReaders(doctor, dataRoot, dirname(root.replace(/[\\/]$/, '')));
    doctor.readFrom('versions', () => ({ values: { oep: docs?.release, docs: docs?.release,
      node: process.versions.node, electron: process.versions.electron } }));
    const report = doctor.report(['maintenance', 'backups', 'versions']);
    console.log(report.files['diagnostics.json']);
    writeFileSync(output, report.zip, { flag: 'wx' });
  } catch {
    console.error('OEP Doctor could not create the local report.');
    process.exitCode = 1;
  }
}
