import * as fs from 'fs/promises';
import { constants } from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import {
  LinkSchema,
  PHOTO_TYPES,
  PROFILE_LIMITS,
  ProfilePatchSchema,
  RecordSchemas,
  parseAbout,
  parseRecord,
  serializeAbout,
  sortRecords,
} from '../schema/profile';
import type { PhotoType, ProfileLink, ProfilePatch, ProfileRecord, RecordKind } from '../schema/profile';
import type { AddedFiles, ProfileDto, ProfileRecords } from '../shared/protocol';
import { ProjectStore, readText, writeAtomic } from './ProjectStore';

const MB = 1024 * 1024;
/** Files AIWA manages itself. They are not listed as uploads, and an upload can never take their names. */
const RESERVED = /^(about\.md|(networks|entities|jobs|projects|subscriptions)\.json|avatar\.(jpe?g|png|webp|gif))$/i;
const HIDDEN = /^(\.ds_store|thumbs\.db|desktop\.ini)$|\.\d+\.\d+\.tmp$/i;
const MIME: Record<PhotoType, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

/** The real type of an image, from its first bytes. */
export function photoType(b: Buffer): PhotoType | undefined {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (/^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return 'gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return undefined;
}

/** A name every system accepts. Only unsafe characters change, so names in any language are kept. */
export function safeFileName(input: string): string {
  const name = input
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/[. ]+$/, '_');
  const ext = path.extname(name).slice(0, 20);
  const stem = Array.from(name.slice(0, name.length - path.extname(name).length));
  while (Buffer.byteLength(stem.join('') + ext) > 230) stem.pop(); // file systems allow 255 bytes; leaves room for " (2)"
  const out = stem.join('') + ext;
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(out) ? `_${out}` : out || '_';
}

/** Everything in `<data folder>/profile`. */
export class ProfileRepo {
  constructor(
    private store: ProjectStore,
    private trash: (file: string) => Promise<void>,
  ) {}

  private get dir() {
    return this.store.profileDir;
  }

  /** Changes run one after the other: each reads the file again, so none of them undoes another. */
  private queue: Promise<unknown> = Promise.resolve();
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** The raw items of a list file. Throws when it cannot be understood, so it is never replaced by an empty list. */
  private async readList(name: string): Promise<unknown[]> {
    let text: string;
    try {
      text = await readText(path.join(this.dir, name));
    } catch (e) {
      if (missing(e)) return [];
      throw e;
    }
    if (!text.trim()) return [];
    let list: unknown;
    try {
      list = JSON.parse(text);
    } catch (e) {
      throw new Error(`profile/${name} is not valid JSON, so it was left as it is. Fix the file first. (${(e as Error).message})`, {
        cause: e,
      });
    }
    if (!Array.isArray(list)) throw new Error(`profile/${name} does not contain a list, so it was left as it is. Fix the file first.`);
    return list;
  }
  private writeList(name: string, list: unknown[]) {
    return writeAtomic(path.join(this.dir, name), JSON.stringify(list, null, 2) + '\n');
  }

  private async names(): Promise<string[]> {
    try {
      return (await fs.readdir(this.dir, { withFileTypes: true })).filter((f) => f.isFile()).map((f) => f.name);
    } catch (e) {
      if (missing(e)) return [];
      throw e;
    }
  }

  /* ───────── user view ───────── */

  private async readAbout() {
    try {
      return parseAbout(await readText(path.join(this.dir, 'about.md')));
    } catch (e) {
      if (missing(e)) return parseAbout('');
      throw e;
    }
  }

  async get(): Promise<ProfileDto> {
    const names = await this.names();
    let links: ProfileLink[] = [];
    let linksError: string | undefined;
    try {
      links = (await this.readList('networks.json')).flatMap((l) => LinkSchema.safeParse(l).data ?? []);
    } catch (e) {
      linksError = (e as Error).message;
    }
    const files = await Promise.all(
      names
        .filter((n) => !RESERVED.test(n) && !HIDDEN.test(n))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .map(async (name) => ({ name, size: (await fs.stat(path.join(this.dir, name)).catch(() => undefined))?.size ?? -1 })),
    );
    return {
      ...(await this.readAbout()),
      links,
      linksError,
      files: files.filter((f) => f.size >= 0), // deleted while listing
      photo: (await this.findPhoto(names))?.version ?? null,
    };
  }

  save(input: ProfilePatch): Promise<void> {
    return this.locked(async () => {
      const { links, ...about } = ProfilePatchSchema.parse(input);
      if (Object.keys(about).length) {
        const old = await this.readAbout();
        const next = serializeAbout({ ...old, ...about });
        if (next !== serializeAbout(old)) await writeAtomic(path.join(this.dir, 'about.md'), next);
      }
      if (links) {
        const old = await this.readList('networks.json');
        const parsed = old.map((raw) => ({ raw, link: LinkSchema.safeParse(raw).data }));
        const next = links.map((l) => {
          const same = parsed.find((p) => p.link?.network === l.network && p.link.url === l.url);
          return same ? { ...(same.raw as object), ...l } : l;
        });
        // Entries the page could not show are kept, not dropped.
        await this.writeList('networks.json', [...next, ...parsed.filter((p) => !p.link).map((p) => p.raw)]);
      }
    });
  }

  /* ───────── photo ───────── */

  private async findPhoto(names?: string[]) {
    const found = await Promise.all(
      (names ?? (await this.names()))
        .filter((n) => PHOTO_TYPES.some((t) => n.toLowerCase() === `avatar.${t}`))
        .map(async (name) => ({ name, mtime: (await fs.stat(path.join(this.dir, name)).catch(() => undefined))?.mtimeMs ?? 0 })),
    );
    const newest = found.sort((a, b) => b.mtime - a.mtime)[0];
    return newest && { file: path.join(this.dir, newest.name), version: `${newest.name}:${newest.mtime}` };
  }

  /** The photo as a data URL, which the page's content policy allows without opening the data folder to it. */
  async photo(): Promise<string | null> {
    const p = await this.findPhoto();
    if (!p || (await fs.stat(p.file)).size > PROFILE_LIMITS.photoMB * MB) return null;
    const data = await fs.readFile(p.file);
    const type = photoType(data);
    return type ? `data:${MIME[type]};base64,${data.toString('base64')}` : null;
  }

  setPhoto(src: string): Promise<void> {
    return this.locked(async () => {
      if (!/\.(jpe?g|png|webp|gif)$/i.test(src)) throw new Error('Choose a JPG, PNG, WebP or GIF image.');
      const st = await fs.stat(src);
      if (!st.isFile()) throw new Error('Choose an image file.');
      if (st.size > PROFILE_LIMITS.photoMB * MB) throw new Error(`The image is larger than ${PROFILE_LIMITS.photoMB} MB.`);
      const data = await fs.readFile(src);
      const type = photoType(data);
      if (!type) throw new Error('This file is not a JPG, PNG, WebP or GIF image.');
      await fs.mkdir(this.dir, { recursive: true });
      const target = path.join(this.dir, `avatar.${type}`);
      const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
      try {
        await fs.writeFile(tmp, data);
        await this.trashPhotos(); // only once the new one is safely on disk
        await fs.rename(tmp, target);
      } catch (e) {
        await fs.rm(tmp, { force: true });
        throw e;
      }
    });
  }

  removePhoto(): Promise<void> {
    return this.locked(() => this.trashPhotos());
  }
  private async trashPhotos() {
    for (const n of await this.names())
      if (PHOTO_TYPES.some((t) => n.toLowerCase() === `avatar.${t}`)) await this.trash(path.join(this.dir, n));
  }

  /* ───────── files ───────── */

  addFiles(sources: string[]): Promise<AddedFiles> {
    return this.locked(async () => {
      await fs.mkdir(this.dir, { recursive: true });
      // Names that differ only in case are one file on Windows and macOS.
      const taken = new Set((await fs.readdir(this.dir)).map((n) => n.toLowerCase()));
      const res: AddedFiles = { added: [], skipped: [] };
      for (const src of sources) {
        const label = path.basename(src);
        try {
          const st = await fs.stat(src);
          if (!st.isFile()) throw new Error('not a file');
          if (st.size > PROFILE_LIMITS.fileMB * MB) throw new Error(`larger than ${PROFILE_LIMITS.fileMB} MB`);
          const safe = safeFileName(label);
          const ext = path.extname(safe);
          const stem = safe.slice(0, safe.length - ext.length);
          let name = safe;
          for (let n = 2; ; n++) {
            if (!taken.has(name.toLowerCase()) && !RESERVED.test(name)) {
              try {
                await fs.copyFile(src, path.join(this.dir, name), constants.COPYFILE_EXCL);
                break;
              } catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; // EEXIST: another window was faster
              }
            }
            name = `${stem} (${n})${ext}`;
          }
          taken.add(name.toLowerCase());
          res.added.push(name);
        } catch (e) {
          res.skipped.push({ name: label, reason: (e as Error).message });
        }
      }
      return res;
    });
  }

  /** The path of an uploaded file; anything else (AIWA's own files, other folders) is refused. */
  async uploadedFile(name: string): Promise<string> {
    if (RESERVED.test(name) || HIDDEN.test(name) || !(await this.names()).includes(name))
      throw new Error(`"${name}" is not in your profile files.`);
    return path.join(this.dir, name);
  }
  deleteFile(name: string): Promise<void> {
    return this.locked(async () => this.trash(await this.uploadedFile(name)));
  }

  /* ───────── records ───────── */

  private async parseList<K extends RecordKind>(kind: K) {
    const raw = await this.readList(`${kind}.json`);
    const seen = new Set<string>();
    const items = raw.map((r) => {
      const rec = parseRecord(kind, r);
      if (!rec || seen.has(rec.id)) return { raw: r }; // unreadable, or a copy of another record's id
      seen.add(rec.id);
      return { raw: r, rec };
    });
    return items as { raw: unknown; rec?: ProfileRecord<K> }[];
  }

  async records(kind: RecordKind): Promise<ProfileRecords> {
    const items = await this.parseList(kind);
    const list = items.flatMap((i) => i.rec ?? []);
    return { records: sortRecords(kind, list), invalid: items.length - list.length };
  }

  saveRecord(kind: RecordKind, id: string | null, input: unknown): Promise<{ id: string }> {
    return this.locked(async () => {
      const data = RecordSchemas[kind].parse(input);
      const items = await this.parseList(kind);
      if (id === null) {
        const rec = { id: randomUUID(), ...data, createdAt: new Date().toISOString() };
        await this.writeList(`${kind}.json`, [...items.map((i) => i.raw), rec]);
        return { id: rec.id };
      }
      if (!items.some((i) => i.rec?.id === id)) throw new Error('This record no longer exists. It may have been deleted elsewhere.');
      await this.writeList(
        `${kind}.json`,
        items.map((i) => (i.rec?.id === id ? { ...(i.raw as object), ...data } : i.raw)),
      );
      return { id };
    });
  }

  /** What a record is called in the delete question. */
  async recordTitle(kind: RecordKind, id: string): Promise<string | undefined> {
    const rec = (await this.parseList(kind)).find((i) => i.rec?.id === id)?.rec as Record<string, unknown> | undefined;
    if (!rec) return undefined;
    if (kind === 'subscriptions') return `${rec.provider} / ${rec.product}`;
    return String(kind === 'jobs' ? `${rec.role} (${rec.company})` : rec.name);
  }

  deleteRecord(kind: RecordKind, id: string): Promise<void> {
    return this.locked(async () => {
      const items = await this.parseList(kind);
      const rest = items.filter((i) => i.rec?.id !== id);
      if (rest.length === items.length) return;
      await this.writeList(
        `${kind}.json`,
        rest.map((i) => i.raw),
      );
    });
  }
}
