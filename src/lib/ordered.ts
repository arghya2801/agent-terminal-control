/** Wails answers each call on its own goroutine, so two sent together can arrive swapped.
 *  This sends one at a time, in the order they were made. */
export function inOrder<A extends unknown[]>(call: (...args: A) => Promise<void>): (...args: A) => Promise<void> {
  let last: Promise<unknown> = Promise.resolve();
  return (...args) => {
    const sent = last.then(() => call(...args));
    last = sent.catch(() => {});
    return sent;
  };
}

/** The same for text, per id: what is written meanwhile goes out in one piece. */
export function joined(write: (id: string, text: string) => Promise<void>): (id: string, text: string) => Promise<void> {
  const busy = new Map<string, Promise<void>>();
  const waiting = new Map<string, { text: string; sent: Promise<void> }>();
  const send = (id: string, text: string) => {
    const sent = write(id, text);
    busy.set(id, sent);
    const done = () => void (busy.get(id) === sent && busy.delete(id));
    sent.then(done, done);
    return sent;
  };
  return (id, text) => {
    const next = waiting.get(id);
    if (next) return (next.text += text), next.sent;
    const before = busy.get(id);
    if (!before) return send(id, text);
    const after = () => {
      const { text: all } = waiting.get(id)!;
      waiting.delete(id);
      return send(id, all);
    };
    const sent = before.then(after, after);
    waiting.set(id, { text, sent });
    return sent;
  };
}
