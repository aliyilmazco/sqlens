/**
 * Target of a Markdown link that runs a command. `encodeURIComponent` keeps
 * parentheses and quotes, so an unbalanced ")" in the SQL (`LIKE '%:)%'`)
 * would end the link early: those characters are percent-encoded as well.
 */
export function commandLinkTarget(command: string, args: readonly unknown[]): string {
  const encoded = encodeURIComponent(JSON.stringify(args)).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `command:${command}?${encoded}`;
}
