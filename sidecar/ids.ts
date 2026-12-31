/** A message id as OpenCode makes them, oldest first. It keeps the one it is given, so the
 *  chat can show a message before the server has it. */
export function mint() {
  const time = BigInt.asUintN(48, BigInt(Date.now()) * 4096n).toString(16).padStart(12, '0');
  return `msg_${time}${Array.from({ length: 14 }, () => Math.floor(Math.random() * 36).toString(36)).join('')}`;
}
