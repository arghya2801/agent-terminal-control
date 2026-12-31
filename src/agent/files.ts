/** Files sent with a message. Each is a data URL; one that is no image carries its name in it. */

/** What every agent's models take, and the API's size limit for one image. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_FILE = 20 * 1024 * 1024;

export const fileName = (url: string) => {
  const m = /^data:[^,]*;name=([^;,]*)/.exec(url);
  return m ? decodeURIComponent(m[1]) : '';
};

/** The type to send a file as, from its first bytes: browsers call a .ts file a video and know
 *  nothing of .go. Null when OpenCode would leave it out. */
export function sendableType(type: string, head: Uint8Array): string | null {
  if (type === 'application/pdf' || String.fromCharCode(...head.slice(0, 5)) === '%PDF-') return 'application/pdf';
  if (!head.includes(0)) return 'text/plain';
  return /^(audio|video)\//.test(type) ? type : null;
}

const read = (f: Blob) =>
  new Promise<string>((done, fail) => {
    const r = new FileReader();
    r.onload = () => done(String(r.result));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(f);
  });

/** `f` as a data URL, or why it can't be sent. `any`: files other than images may be too. */
export async function toUrl(f: File, any: boolean): Promise<{ url: string } | { problem: string }> {
  const name = f.name || 'That file';
  if (IMAGE_TYPES.includes(f.type)) return f.size > MAX_IMAGE ? { problem: `${name} is over 5 MB` } : { url: await read(f) };
  if (!any) return { problem: `${name} is not a PNG, JPEG, GIF or WebP image` };
  if (f.size > MAX_FILE) return { problem: `${name} is over 20 MB` };
  const type = sendableType(f.type, new Uint8Array(await f.slice(0, 8192).arrayBuffer()));
  if (!type) return { problem: `${name} is not text, an image, a PDF, audio or video` };
  const url = await read(f);
  return { url: `data:${type};name=${encodeURIComponent(name)};base64,${url.slice(url.indexOf(',') + 1)}` };
}
