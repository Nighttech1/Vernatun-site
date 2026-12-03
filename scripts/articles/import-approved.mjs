import fs from 'node:fs';
import { importBundle } from './factory.mjs';
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
if (payload.schema_version !== 1 || !Array.isArray(payload.articles)) throw new Error('Invalid bundle');
importBundle(payload.articles, 'content/factory');
