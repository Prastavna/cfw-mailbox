/**
 * Small structured log lines for requests. They never carry mail bodies, query
 * strings, tokens or secrets: only a request ID, the method, the path and the
 * response status.
 */

const MAX_TEXT = 300;

function clean(value: string): string {
	return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, MAX_TEXT);
}

export interface RequestErrorLog {
	requestId: string;
	method: string;
	path: string;
	status: number;
}

export function logRequestError(fields: RequestErrorLog): void {
	console.error(
		JSON.stringify({
			level: fields.status >= 500 ? "error" : "warn",
			message: "request failed",
			requestId: clean(fields.requestId),
			method: clean(fields.method),
			path: clean(fields.path),
			status: fields.status,
		}),
	);
}
