import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleInbound } from "../workers/email/inbound";
import { splitSubaddress } from "../workers/email/subaddress";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { eml, inbound, makeMailbox } from "./helpers";

describe("splitSubaddress", () => {
	it("strips the tag and keeps the base address", () => {
		expect(splitSubaddress("Team+AbC123@Example.test")).toEqual({
			address: "team@example.test",
			tag: "AbC123",
		});
	});

	it("leaves ordinary addresses alone", () => {
		expect(splitSubaddress("support@example.test")).toEqual({
			address: "support@example.test",
			tag: null,
		});
	});

	it("keeps the rest of the tag when it contains a plus", () => {
		expect(splitSubaddress("user+a+b@example.test")).toEqual({
			address: "user@example.test",
			tag: "a+b",
		});
	});
});

describe("plus-addressed mail", () => {
	it("files a tagged recipient under the base mailbox", async () => {
		const mailbox = await makeMailbox();
		const [local, domain] = mailbox.address.split("@");
		const tagged = `${local}+tag@${domain}`;
		const { message, rejected } = inbound(
			eml({ to: tagged, messageId: "plus@sender.test", text: "Hello" }),
			tagged,
		);

		await handleInbound(message, env);

		expect(rejected).toEqual([]);
		expect(await getMailbox(env, mailbox.id).hasMessage("plus@sender.test")).toBe(true);
	});
});
