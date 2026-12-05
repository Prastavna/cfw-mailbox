/**
 * Mailing lists in the address book: a name and a set of addresses that the
 * composer can drop into a message in one step. Members don't have to be saved
 * contacts, and a contact can be on any number of lists.
 */
import {
	ADDRESS_BOOK_LIMITS,
	type ContactGroup,
	type ContactGroupInput,
	type ContactGroupMember,
	type ContactGroupSummary,
} from "../../shared/api";
import { isValidAddress, normalizeAddress } from "../../shared/address";
import type { VCardContact } from "../../shared/vcard";
import { fail, ok, type Result } from "../lib/result";

type GroupRow = { id: string; name: string; created_at: number; updated_at: number };
type SummaryRow = GroupRow & { member_count: number };
type MemberRow = { name: string; address: string };

const likeEscape = (q: string) => q.trim().toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`);

/** Trims, lower-cases and de-duplicates; rejects invalid addresses. */
function clean(input: ContactGroupInput): Result<{ name: string; members: ContactGroupMember[] }> {
	const name = input.name.trim().slice(0, ADDRESS_BOOK_LIMITS.groupName);
	if (!name) return fail("invalid", "Give the group a name");
	const members: ContactGroupMember[] = [];
	const seen = new Set<string>();
	for (const member of input.members) {
		const address = normalizeAddress(member.address ?? "");
		if (!address) continue;
		if (!isValidAddress(address)) return fail("invalid", `"${address}" isn't a valid email address`);
		if (seen.has(address)) continue;
		seen.add(address);
		members.push({ address, name: (member.name ?? "").trim().slice(0, ADDRESS_BOOK_LIMITS.groupMemberName) });
	}
	if (!members.length) return fail("invalid", "Add at least one member");
	if (members.length > ADDRESS_BOOK_LIMITS.membersPerGroup) {
		return fail("invalid", `A group can have at most ${ADDRESS_BOOK_LIMITS.membersPerGroup} members`);
	}
	return ok({ name, members });
}

const countGroups = (sql: SqlStorage) => sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM contact_groups").one().n;

function nameTaken(sql: SqlStorage, name: string, exceptId: string | null): boolean {
	return (
		sql
			.exec<{ id: string }>(
				"SELECT id FROM contact_groups WHERE lower(name) = lower(?) AND (? IS NULL OR id != ?) LIMIT 1",
				name,
				exceptId,
				exceptId,
			)
			.toArray().length > 0
	);
}

function readMembers(sql: SqlStorage, id: string): ContactGroupMember[] {
	return sql
		.exec<MemberRow>("SELECT name, address FROM contact_group_members WHERE group_id = ? ORDER BY position", id)
		.toArray()
		.map((m) => ({ name: m.name, address: m.address }));
}

function writeMembers(sql: SqlStorage, id: string, members: ContactGroupMember[]): void {
	sql.exec("DELETE FROM contact_group_members WHERE group_id = ?", id);
	members.forEach((member, position) =>
		sql.exec(
			"INSERT INTO contact_group_members (group_id, address, name, position) VALUES (?, ?, ?, ?)",
			id,
			member.address,
			member.name,
			position,
		),
	);
}

export function getGroup(sql: SqlStorage, id: string): ContactGroup | null {
	const row = sql.exec<GroupRow>("SELECT * FROM contact_groups WHERE id = ?", id).toArray()[0];
	if (!row) return null;
	return {
		id: row.id,
		name: row.name,
		members: readMembers(sql, row.id),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export function listGroups(sql: SqlStorage, query = "", limit: number = ADDRESS_BOOK_LIMITS.groups): ContactGroupSummary[] {
	const q = likeEscape(query);
	return sql
		.exec<SummaryRow>(
			`SELECT g.*, (SELECT COUNT(*) FROM contact_group_members m WHERE m.group_id = g.id) AS member_count
			 FROM contact_groups g
			 WHERE ?1 = '' OR lower(g.name) LIKE '%' || ?1 || '%' ESCAPE '\\'
			    OR EXISTS (
			      SELECT 1 FROM contact_group_members m
			      WHERE m.group_id = g.id
			        AND (m.address LIKE '%' || ?1 || '%' ESCAPE '\\' OR lower(m.name) LIKE '%' || ?1 || '%' ESCAPE '\\')
			    )
			 ORDER BY lower(g.name), g.created_at
			 LIMIT ?2`,
			q,
			limit,
		)
		.toArray()
		.map((r) => ({
			id: r.id,
			name: r.name,
			memberCount: r.member_count,
			createdAt: r.created_at,
			updatedAt: r.updated_at,
		}));
}

/** Call inside a transaction. */
export function createGroup(sql: SqlStorage, input: ContactGroupInput, now = Date.now()): Result<ContactGroup> {
	const cleanInput = clean(input);
	if (!cleanInput.ok) return cleanInput;
	if (countGroups(sql) >= ADDRESS_BOOK_LIMITS.groups) return fail("invalid", `At most ${ADDRESS_BOOK_LIMITS.groups} groups`);
	if (nameTaken(sql, cleanInput.value.name, null)) return fail("conflict", `A group named "${cleanInput.value.name}" already exists`);
	const id = crypto.randomUUID();
	sql.exec("INSERT INTO contact_groups (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)", id, cleanInput.value.name, now, now);
	writeMembers(sql, id, cleanInput.value.members);
	return ok(getGroup(sql, id)!);
}

/** Call inside a transaction. */
export function updateGroup(sql: SqlStorage, id: string, input: ContactGroupInput, now = Date.now()): Result<ContactGroup> {
	if (!getGroup(sql, id)) return fail("not_found", "Group not found");
	const cleanInput = clean(input);
	if (!cleanInput.ok) return cleanInput;
	if (nameTaken(sql, cleanInput.value.name, id)) return fail("conflict", `A group named "${cleanInput.value.name}" already exists`);
	sql.exec("UPDATE contact_groups SET name = ?, updated_at = ? WHERE id = ?", cleanInput.value.name, now, id);
	writeMembers(sql, id, cleanInput.value.members);
	return ok(getGroup(sql, id)!);
}

/** Call inside a transaction. */
export function deleteGroup(sql: SqlStorage, id: string): boolean {
	if (!getGroup(sql, id)) return false;
	sql.exec("DELETE FROM contact_group_members WHERE group_id = ?", id);
	sql.exec("DELETE FROM contact_groups WHERE id = ?", id);
	return true;
}

/** Group names containing any of these addresses, for a vCard export. */
export function groupNamesForAddresses(sql: SqlStorage): Map<string, string[]> {
	const map = new Map<string, string[]>();
	for (const row of sql
		.exec<{ address: string; name: string }>(
			`SELECT m.address, g.name FROM contact_group_members m JOIN contact_groups g ON g.id = m.group_id
			 ORDER BY lower(g.name), m.position`,
		)
		.toArray()) {
		const list = map.get(row.address) ?? [];
		if (!list.includes(row.name)) list.push(row.name);
		map.set(row.address, list);
	}
	return map;
}

/**
 * Adds the CATEGORIES on imported cards as groups. Existing groups gain the
 * card's addresses; unknown groups are created until the limit is reached.
 * Call inside a transaction.
 */
export function importCategories(sql: SqlStorage, cards: VCardContact[], now = Date.now()): number {
	let added = 0;
	for (const card of cards) {
		const addresses = [...new Set(card.emails.map(normalizeAddress).filter(isValidAddress))];
		if (!addresses.length || !card.groups?.length) continue;
		for (const raw of card.groups) {
			const name = raw.trim().slice(0, ADDRESS_BOOK_LIMITS.groupName);
			if (!name) continue;
			let row = sql.exec<GroupRow>("SELECT * FROM contact_groups WHERE lower(name) = lower(?)", name).toArray()[0];
			if (!row) {
				if (countGroups(sql) >= ADDRESS_BOOK_LIMITS.groups) continue;
				const id = crypto.randomUUID();
				sql.exec("INSERT INTO contact_groups (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)", id, name, now, now);
				row = { id, name, created_at: now, updated_at: now };
				added++;
			}
			const current = readMembers(sql, row.id);
			const seen = new Set(current.map((m) => m.address));
			let position = current.length;
			for (const address of addresses) {
				if (position >= ADDRESS_BOOK_LIMITS.membersPerGroup) break;
				if (seen.has(address)) continue;
				sql.exec(
					"INSERT OR IGNORE INTO contact_group_members (group_id, address, name, position) VALUES (?, ?, ?, ?)",
					row.id,
					address,
					card.name.trim().slice(0, ADDRESS_BOOK_LIMITS.groupMemberName),
					position++,
				);
				seen.add(address);
			}
			sql.exec("UPDATE contact_groups SET updated_at = ? WHERE id = ?", now, row.id);
		}
	}
	return added;
}
