/** 0-based, like vscode.Range. */
export interface LineRange {
  startLine: number;
  startCharacter: number;
  endLine: number;
  endCharacter: number;
}

/** Offset <-> line/character conversion for one text. */
export class LineIndex {
  private readonly lineStarts: number[] = [0];

  constructor(private readonly text: string) {
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) {
        this.lineStarts.push(i + 1);
      }
    }
  }

  get lineCount(): number {
    return this.lineStarts.length;
  }

  /** Length of a line without its line break. */
  lineLength(line: number): number {
    const start = this.lineStarts[line];
    let end = line + 1 < this.lineStarts.length ? this.lineStarts[line + 1] - 1 : this.text.length;
    if (end > start && this.text.charCodeAt(end - 1) === 13) {
      end--;
    }
    return end - start;
  }

  offsetAt(line: number, character: number): number {
    if (line < 0) {
      return 0;
    }
    if (line >= this.lineStarts.length) {
      return this.text.length;
    }
    return this.lineStarts[line] + Math.max(0, Math.min(character, this.lineLength(line)));
  }

  positionAt(offset: number): { line: number; character: number } {
    const clamped = Math.max(0, Math.min(offset, this.text.length));
    let low = 0;
    let high = this.lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.lineStarts[mid] <= clamped) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return { line: low, character: clamped - this.lineStarts[low] };
  }

  rangeOf(start: number, end: number): LineRange {
    const s = this.positionAt(start);
    const e = this.positionAt(end);
    return { startLine: s.line, startCharacter: s.character, endLine: e.line, endCharacter: e.character };
  }
}
