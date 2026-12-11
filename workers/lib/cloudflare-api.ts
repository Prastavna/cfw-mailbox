/**
 * The small part of the Cloudflare API this app uses to subscribe sending
 * domains to the delivery-events queue.
 *
 * The token is an operator secret with `Queues Write` and `Zone Read`. It is
 * never returned to the browser and never logged. The transport is injectable
 * so tests never touch the network.
 */

const API_BASE = "https://api.cloudflare.com/client/v4";

export const cloudflareApiTransport = {
	fetch: (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => fetch(input, init),
};

export class CloudflareApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly codes: number[] = [],
	) {
		super(message);
		this.name = "CloudflareApiError";
	}
}

interface CloudflareEnvelope<T> {
	success: boolean;
	result: T;
	errors?: { code?: number; message?: string }[];
	result_info?: { page: number; per_page: number; total_pages: number; count: number; total_count: number };
}

/** One call to the Cloudflare API. Never include the token in an error or log. */
export async function cloudflareRequest<T>(
	token: string,
	path: string,
	init: { method?: string; body?: unknown } = {},
): Promise<T> {
	const response = await cloudflareApiTransport.fetch(`${API_BASE}${path}`, {
		method: init.method ?? "GET",
		headers: {
			authorization: `Bearer ${token}`,
			accept: "application/json",
			...(init.body === undefined ? {} : { "content-type": "application/json" }),
		},
		...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
		signal: AbortSignal.timeout(15_000),
	});
	let payload: CloudflareEnvelope<T> | null = null;
	try {
		payload = (await response.json()) as CloudflareEnvelope<T>;
	} catch {
		// A non-JSON answer is still an API failure.
	}
	if (!response.ok || !payload?.success) {
		const message = payload?.errors?.map((error) => error.message).filter(Boolean).join("; ") || `Cloudflare API answered ${response.status}`;
		const codes = payload?.errors?.map((error) => error.code).filter((code): code is number => typeof code === "number") ?? [];
		throw new CloudflareApiError(message, response.status, codes);
	}
	return payload.result;
}

/** All result pages, up to a bound, so a full account cannot make one request long. */
export async function cloudflareList<T>(token: string, path: string, maxPages = 10): Promise<T[]> {
	const separator = path.includes("?") ? "&" : "?";
	const first = await cloudflareRequest<T[]>(token, `${path}${separator}page=1&per_page=50`);
	const all = [...first];
	// The envelope's result_info is not returned by cloudflareRequest, so list a
	// second page only when the first is full. This is enough for the small
	// number of domains and subscriptions here.
	for (let page = 2; page <= maxPages && all.length % 50 === 0; page++) {
		const next = await cloudflareRequest<T[]>(token, `${path}${separator}page=${page}&per_page=50`);
		if (!next.length) break;
		all.push(...next);
		if (next.length < 50) break;
	}
	return all;
}
