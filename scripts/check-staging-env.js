import 'dotenv/config';
import { validateStagingEnvironment } from '../lib/staging-config.js';

const { errors, warnings } = validateStagingEnvironment(process.env);

for (const warning of warnings) {
  console.warn('NOTICE: ' + warning);
}

if (errors.length) {
  console.error('DM Pilot staging preflight failed:');
  for (const error of errors) console.error('- ' + error);
  process.exitCode = 1;
} else {
  console.log('DM Pilot tenant staging configuration preflight passed.');
  console.log('No configuration values or secrets were printed.');
}
