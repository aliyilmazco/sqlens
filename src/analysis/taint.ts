import { PHPASTAnalyzer, SQLCall } from "./phpAst";
import { riskForSource } from "./coreBuiltins";
import { DynPart, FlowSource, canBeSafeIn } from "./coreValue";

export interface TaintSource {
  type:
    | "GET" | "POST" | "REQUEST" | "COOKIE" | "SERVER" | "SESSION"
    | "FILES" | "ENV" | "INPUT_STREAM" | "GETENV" | "ARGV";
  variable: string;
  line: number;
  column: number;
}

export interface TaintSink {
  type: "SQL_QUERY";
  method: string;
  line: number;
  column: number;
  variables: string[];
}

export interface TaintFlow {
  source: TaintSource;
  sink: TaintSink;
  path: string[];
  risk: "HIGH" | "MEDIUM" | "LOW";
}

export function toTaintSink(call: SQLCall): TaintSink {
  return {
    type: "SQL_QUERY",
    method: call.method,
    line: call.line,
    column: call.column,
    variables: call.variables || [],
  };
}

function flowFor(source: FlowSource, sink: TaintSink, via: string | null): TaintFlow {
  const path = [source.variable, ...source.path];
  if (via && !path.includes(via)) {
    path.push(via);
  }
  path.push(sink.method);
  return {
    source: { type: source.type, variable: source.variable, line: source.line, column: source.column },
    sink,
    path,
    risk: source.risk,
  };
}

/** Taint flows for the unsafe user-input parts found in one SQL call. */
export function buildTaintFlows(sink: TaintSink, parts: readonly DynPart[]): TaintFlow[] {
  const flows = new Map<string, TaintFlow>();
  for (const part of parts) {
    for (const source of part.value.taint) {
      const flow = flowFor(source, sink, part.via);
      const id = `${source.line}:${source.column}:${source.variable}`;
      // The same input can reach the text on several paths; the first one tells enough.
      flows.set(id, flows.get(id) ?? flow);
    }
  }
  return [...flows.values()];
}

/**
 * Taint analysis from user input (superglobals, php://input, getenv, $argv,
 * framework request objects, filter_input) to SQL sinks.
 *
 * The data flow is computed on the AST by the same single pass that detects the
 * queries (see coreFlow.ts): it is scoped per function / method / closure,
 * flow-sensitive (reassignment clears taint), and sanitization applies only to
 * the value that flows into the SQL. This class is the standalone entry point for
 * callers that already have SQL calls (sinks) and the code.
 */
export class TaintAnalyzer {
  analyzeTaintFlow(code: string, sqlCalls: SQLCall[]): TaintFlow[] {
    if (!code || sqlCalls.length === 0) {
      return [];
    }

    const probes = new Map<number, string[]>();
    for (const call of sqlCalls) {
      const names = probes.get(call.line) ?? [];
      for (const variable of call.variables || []) {
        if (!names.includes(variable)) {
          names.push(variable);
        }
      }
      probes.set(call.line, names);
    }

    const analysis = new PHPASTAnalyzer().analyze(code, probes);
    const flows: TaintFlow[] = [];

    for (const call of sqlCalls) {
      const sink = toTaintSink(call);
      const detected = analysis.calls.find((c) => c.line === call.line && c.column === call.column)
        ?? analysis.calls.find((c) => c.line === call.line);
      if (detected) {
        flows.push(...buildTaintFlows(sink, analysis.taintedParts.get(detected) ?? []));
        continue;
      }

      // The sink was not recognized as a query here: judge its variables by the
      // values they hold at that line. Without the SQL text the quoting context
      // is unknown, so escaped values count as sanitized.
      const values = analysis.probes.get(call.line);
      if (!values) {
        continue;
      }
      for (const variable of call.variables || []) {
        const value = values.get(variable);
        if (!value || canBeSafeIn(value, "'")) {
          continue;
        }
        for (const source of value.taint) {
          flows.push(flowFor(source, sink, null));
        }
      }
    }

    return flows;
  }

  /** Risk of a source; cookies and client-controlled $_SERVER keys are HIGH. */
  assessRisk(source: TaintSource): "HIGH" | "MEDIUM" | "LOW" {
    const key = /\[\s*['"]?([A-Za-z_]+)/.exec(source.variable)?.[1] ?? null;
    return riskForSource(source.type, key);
  }

  isVariableTainted(variableName: string, sources: TaintSource[]): boolean {
    return sources.some(
      (source) =>
        source.variable.includes(variableName) ||
        variableName.includes(source.variable.replace(/[^a-zA-Z0-9_]/g, ""))
    );
  }
}
