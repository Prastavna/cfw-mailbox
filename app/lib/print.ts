import type { MessageDetail, ThreadSummary } from "../../shared/api";
import { attachmentUrl } from "./api";
import { renderEmailHtml } from "./email-html";

/**
 * Prints a conversation the way Gmail does: heading, then each message with
 * its headers and sanitised body. Bodies go through the same pipeline as the
 * reader (DOMPurify, no scripts); remote images are dropped so printing
 * doesn't tell a sender it was opened.
 *
 * The document is written into a hidden same-origin iframe and printed from
 * there: no popup, nothing extra in the page, and the app's CSP still applies.
 */

const escapeHtml = (s: string) =>
	s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const list = (as: { name: string; address: string }[]) => as.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ");

function bodyFor(message: MessageDetail, mailboxId: string, parser: DOMParser): string {
	if (!message.html) {
		const text = message.text?.trim();
		return text ? `<pre class="text">${escapeHtml(text)}</pre>` : `<p class="empty">(no message text)</p>`;
	}
	const rendered = renderEmailHtml(message.html, {
		attachments: message.attachments,
		inlineImageUrl: (a) => new URL(attachmentUrl(mailboxId, message.id, a.id, true), location.origin).href,
		showRemoteImages: false,
		showQuoted: true,
	});
	const parsed = parser.parseFromString(rendered.document, "text/html");
	// Remote images would be tracking pixels; inline images point at this app.
	for (const img of [...parsed.body.querySelectorAll("img")]) {
		const src = img.getAttribute("src") ?? "";
		if (/^\s*(https?:)?\/\//i.test(src)) img.remove();
	}
	return parsed.body.innerHTML;
}

export function printThread(thread: ThreadSummary, messages: MessageDetail[], mailboxId: string): boolean {
	const iframe = document.createElement("iframe");
	iframe.setAttribute("aria-hidden", "true");
	iframe.setAttribute("tabindex", "-1");
	iframe.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none;";
	document.body.appendChild(iframe);
	const frameDocument = iframe.contentDocument;
	const frameWindow = iframe.contentWindow;
	if (!frameDocument || !frameWindow) {
		iframe.remove();
		return false;
	}

	const parser = new DOMParser();
	const parts = messages.map((m) => {
		const to = list(m.to) || "undisclosed recipients";
		const cc = m.cc.length ? `<div><span>cc:</span> ${escapeHtml(list(m.cc))}</div>` : "";
		const files = m.attachments.filter((a) => a.disposition === "attachment");
		const attachments = files.length
			? `<p class="files"><strong>Attachments:</strong> ${files.map((a) => escapeHtml(a.filename)).join(", ")}</p>`
			: "";
		return `<section class="message">
			<div class="head">
				<div class="from">${escapeHtml(m.from.name || m.from.address)}${m.from.name ? ` <span class="addr">&lt;${escapeHtml(m.from.address)}&gt;</span>` : ""}</div>
				<div class="date">${escapeHtml(new Date(m.sentAt).toLocaleString())}</div>
			</div>
			<div class="meta">
				<div><span>to:</span> ${escapeHtml(to)}</div>
				${cc}
				<div><span>subject:</span> ${escapeHtml(m.subject || "(no subject)")}</div>
			</div>
			<div class="body">${bodyFor(m, mailboxId, parser)}</div>
			${attachments}
		</section>`;
	});

	const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(thread.subject || "(no subject)")}</title>
		<style>
			@page { margin: 18mm; }
			body { font: 13px/1.5 Arial, Helvetica, sans-serif; color: #202124; margin: 0; background: #fff; }
			h1 { font-size: 20px; font-weight: 500; margin: 0 0 16px; }
			.message { border-top: 1px solid #dadce0; padding: 14px 0; page-break-inside: avoid; }
			.head { display: flex; justify-content: space-between; gap: 12px; }
			.from { font-weight: 600; }
			.addr, .date, .meta, .files { color: #5f6368; font-size: 12px; }
			.meta { margin: 4px 0 12px; }
			.body img { max-width: 100%; height: auto; }
			.body table { max-width: 100%; }
			.body blockquote { margin: 0; padding-left: 10px; border-left: 2px solid #dadce0; color: #5f6368; }
			.text { white-space: pre-wrap; font-family: inherit; margin: 0; }
			.empty { color: #5f6368; font-style: italic; }
			.files { margin-top: 12px; }
		</style></head><body>
		<h1>${escapeHtml(thread.subject || "(no subject)")}</h1>
		${parts.join("\n")}
		</body></html>`;

	frameDocument.open();
	frameDocument.write(html);
	frameDocument.close();

	const cleanup = () => setTimeout(() => iframe.remove(), 1000);
	frameWindow.onafterprint = cleanup;
	// Give layout and inline images a moment, then print.
	setTimeout(() => {
		frameWindow.focus();
		frameWindow.print();
		// Safari doesn't fire afterprint reliably.
		setTimeout(() => iframe.remove(), 60_000);
	}, 200);
	return true;
}
