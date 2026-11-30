// Scoped upload references adapted from AEP src/host_runtime/workflow_uploads.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { HttpError } from '../http/errors.ts';

export const workflowUploadLimit = 10 * 1024 * 1024;
export const workflowUploadTypes = ['.png', '.jpg', '.jpeg', '.pdf', '.eml', '.msg', '.xlsx'] as const;
const invalid = () => new HttpError(422, 'workflow-upload-invalid');
type Upload = { name: string; bytes: Buffer; channel?: string; expires: number };

export class WorkflowUploads {
  private readonly items = new Map<string, Upload>();
  private bytes = 0;

  remove(id: string) {
    const item = this.items.get(id);
    if (!item) return;
    this.bytes -= item.bytes.length;
    this.items.delete(id);
  }

  add(name: string, bytes: Uint8Array, channel?: string) {
    if (!name || name.length > 255 || !name.isWellFormed() || /[\\/:\p{Cc}]/u.test(name) ||
        !workflowUploadTypes.some(suffix => suffix === extname(name).toLowerCase()) ||
        !bytes.length || bytes.length > workflowUploadLimit) throw invalid();
    const now = Date.now();
    for (const [id, upload] of this.items) if (upload.expires <= now) this.remove(id);
    while (this.items.size >= 32 || this.bytes + bytes.length > 48 * 1024 * 1024) this.remove(this.items.keys().next().value!);
    const id = randomUUID();
    this.items.set(id, { name, bytes: Buffer.from(bytes), channel, expires: now + 15 * 60_000 });
    this.bytes += bytes.length;
    return { id, name };
  }

  get(id: unknown, channel?: string) {
    const upload = typeof id === 'string' ? this.items.get(id) : undefined;
    if (!upload || upload.channel !== channel || upload.expires <= Date.now()) throw invalid();
    return upload;
  }
}
