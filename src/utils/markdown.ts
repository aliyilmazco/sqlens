/**
 * Plain text for a Markdown document. Every punctuation character is escaped,
 * so text from the PHP code can neither format anything nor add a link.
 * `MarkdownString.appendText()` does that as well, but it makes all spaces
 * non-breaking: long messages did not wrap and ran out of the hover.
 */
export function plainMarkdown(text: string): string {
  return text.replace(/\s+/g, " ").replace(/[!-/:-@[-`{-~]/g, "\\$&");
}
