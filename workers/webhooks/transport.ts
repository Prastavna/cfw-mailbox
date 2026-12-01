/**
 * How the Worker reaches a webhook endpoint. Tests replace `send`, so no test
 * ever makes a real network request.
 */
export const webhookTransport = {
	send: (url: string, init: RequestInit): Promise<Response> => fetch(url, init),
};
