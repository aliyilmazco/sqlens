import { SQLDetector, SQLDetectionResult } from "./sqlDetect";
import { AntiPatternDetector } from "./antiPatterns";
import { AntiPattern } from "./rules/ruleTypes";
import { SQLCall } from "./phpAst";
import { IgnoreComments } from "./suppression";

/** What is known about one query. */
export interface QueryFindings {
  /** No user input reaches the SQL. The findings alone do not tell: the rule for it can be turned off. */
  isSafe: boolean;
  shown: AntiPattern[];
  /** Silenced by a comment. */
  ignored: AntiPattern[];
}

interface CacheEntry {
  version: number;
  /** Document text the entry was computed from; versions restart when a file is reopened. */
  code: string;
  detection: SQLDetectionResult;
  ignoreComments: IgnoreComments;
  /**
   * Findings per query, keyed by position and SQL text: two queries can share a
   * line, and a caller may still hold a query of an older document text.
   */
  findings: Map<string, QueryFindings>;
}

/** Default number of documents kept (least recently used ones are dropped). */
export const DEFAULT_CACHE_DOCUMENTS = 200;

function queryKey(query: SQLCall): string {
  return `${query.line}:${query.column}:${query.method}:${query.sql}`;
}

export class AnalysisCache {
  private cache = new Map<string, CacheEntry>();
  private sqlDetector = new SQLDetector();
  private antiPatternDetector = new AntiPatternDetector();

  constructor(private readonly maxDocuments: number = DEFAULT_CACHE_DOCUMENTS) {}

  getDetection(uri: string, version: number, code: string): SQLDetectionResult {
    return this.entryFor(uri, version, code).detection;
  }

  /** Findings to report for a query. */
  getAntiPatterns(uri: string, version: number, code: string, query: SQLCall): AntiPattern[] {
    return this.getFindings(uri, version, code, query).shown;
  }

  /** Findings of a query, those that a comment silences included. */
  getFindings(uri: string, version: number, code: string, query: SQLCall): QueryFindings {
    const { findings, ignoreComments } = this.entryFor(uri, version, code);
    const key = queryKey(query);
    let result = findings.get(key);
    if (!result) {
      result = { isSafe: query.isSafe, shown: [], ignored: [] };
      for (const pattern of this.antiPatternDetector.detectAntiPatterns(query)) {
        (ignoreComments.isIgnored(pattern.type, query) ? result.ignored : result.shown).push(pattern);
      }
      findings.set(key, result);
    }
    return result;
  }

  getIgnoreComments(uri: string, version: number, code: string): IgnoreComments {
    return this.entryFor(uri, version, code).ignoreComments;
  }

  get detector(): SQLDetector {
    return this.sqlDetector;
  }

  /** Number of cached documents. */
  get size(): number {
    return this.cache.size;
  }

  updateDisabledRules(disabledRules: string[]): void {
    this.antiPatternDetector = new AntiPatternDetector(disabledRules);
    this.clear();
  }

  /** `sqlens.frameworks`: only these database APIs are analyzed (unknown ones always are). */
  updateFrameworks(frameworks: readonly string[]): void {
    this.sqlDetector.setEnabledFrameworks(frameworks);
    this.clear();
  }

  /** Drop a document (call on close so a reopened file is analyzed again). */
  invalidate(uri: string): void {
    this.cache.delete(uri);
  }

  clear(): void {
    this.cache.clear();
  }

  private entryFor(uri: string, version: number, code: string): CacheEntry {
    const entry = this.cache.get(uri);
    // The text comparison is a native memcmp after the length check; it catches a
    // reopened document whose version restarted at 1 with different content.
    if (entry && entry.code.length === code.length && entry.code === code) {
      entry.version = version;
      this.touch(uri, entry);
      return entry;
    }

    const fresh: CacheEntry = {
      version,
      code,
      detection: this.sqlDetector.detectSQLInDocument(code),
      ignoreComments: new IgnoreComments(code),
      findings: new Map(),
    };
    this.touch(uri, fresh);
    return fresh;
  }

  /** Mark as most recently used and evict the least recently used documents. */
  private touch(uri: string, entry: CacheEntry): void {
    this.cache.delete(uri);
    this.cache.set(uri, entry);
    while (this.cache.size > this.maxDocuments) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.cache.delete(oldest);
    }
  }
}
