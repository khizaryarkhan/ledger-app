"use client";

/** Users of the dye house: who they are, the job they do and what they may open. Built like Resource Management's People screen. */

import { useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { useRole } from "@/components/use-role";
import { Eye, KeyRound, Loader2, Pencil, Plus, Trash2, UserCheck, UserX } from "lucide-react";
import { Button, Toast } from "@/components/ui";
import { useData } from "@/components/data-provider";
import { ListChips, ListFoot, ListHead, ListPage, ListPageHeader, ListScroll, ListToolbar, listRow, listTable, useListView, type ListColumn } from "@/components/list-view";
import { ListFilterBar, RowMenu, openRow } from "@/components/row-actions";
import { UserDrawer, type UserTab } from "@/components/dyehouse-users/user-drawer";
import { askConfirm } from "@/lib/dialogs";
import { switchToUser } from "@/lib/switch-to";
import { matches } from "@/lib/dyeing/batch-list";
import { ACCESS_INFO, accessOf } from "@/lib/dyeing/user-access";
import { WORK_ROLES, WORK_ROLE_INFO, jobsFrom, jobsLabel, type WorkRole } from "@/lib/dyeing/work-roles";

export interface DyehouseUser {
  id: string; name: string; email: string; role: string; status: string;
  roleId: string | null; roleName: string | null; rolePreset: string | null; workRole: string | null; department: string | null;
  /** The account belongs to this organisation; false for someone added from another. */
  home: boolean;
}
type Tab = "Active" | "Inactive" | "all";
type Open = { user: DyehouseUser | null; tab?: UserTab; job?: WorkRole };

const OTHER_ROLE: Record<string, string> = { rep: "Collector", employee: "Timesheet only" };
export const accessLabel = (u: DyehouseUser) => { const a = accessOf(u); return a ? ACCESS_INFO[a].label : u.roleName ?? OTHER_ROLE[u.role] ?? u.role; };
const jobLabel = (u: DyehouseUser) => jobsLabel(jobsFrom(u.workRole)) || "Not set";

export function DyehouseUsers() {
  const { data: session, update } = useSession();
  const me = session?.user as { id?: string } | undefined, role = useRole();
  const isAdmin = role === "company_admin" || role === "super_admin";
  const { refresh } = useData();
  const [users, setUsers] = useState<DyehouseUser[] | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<Open | null>(null);
  const [tab, setTab] = useState<Tab>("Active");
  const [q, setQ] = useState("");
  const [switching, setSwitching] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);

  async function load() {
    const res = await fetch("/api/org/users").catch(() => null);
    const d = await res?.json().catch(() => null);
    if (!res?.ok || !Array.isArray(d)) { setErr(d?.error || "Could not load the users."); return; }
    setErr(""); setUsers(d.filter((u: DyehouseUser) => u.role !== "super_admin"));
  }
  useEffect(() => { if (isAdmin) load(); }, [isAdmin]);

  async function call(method: "PATCH" | "DELETE", url: string, body: unknown, done: string) {
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setToast(res?.ok ? { message: done, type: "success" } : { message: d?.error || "That did not work. Try again.", type: "error" });
    load();
  }
  async function switchTo(u: DyehouseUser) {
    setSwitching(u.id);
    const problem = await switchToUser(u.id, update);
    if (problem) { setToast({ message: problem, type: "error" }); setSwitching(null); }
  }
  async function setStatus(u: DyehouseUser, status: "Active" | "Inactive") {
    if (status === "Inactive" && !await askConfirm(`Deactivate ${u.name}? They can no longer sign in. Their history stays, and you can activate them again.`)) return;
    call("PATCH", "/api/org/users", { userId: u.id, status }, status === "Active" ? `${u.name} can sign in again` : `${u.name} is deactivated`);
  }
  async function remove(u: DyehouseUser) {
    if (!await askConfirm(`Remove ${u.name}'s login for good? To stop them for a while, deactivate them instead.`)) return;
    call("DELETE", `/api/org/users?userId=${u.id}`, null, `${u.name} is removed`);
  }

  const found = useMemo(() => (users ?? []).filter(u => matches(q, [u.name, u.email, u.department, jobLabel(u), accessLabel(u)])), [users, q]);
  const shown = useMemo(() => found.filter(u => tab === "all" || u.status === tab), [found, tab]);
  const uncovered = useMemo(() => {
    const done = new Set((users ?? []).filter(u => u.status === "Active").flatMap(u => jobsFrom(u.workRole)));
    return WORK_ROLES.filter(r => !done.has(r));
  }, [users]);
  const COLS = useMemo<ListColumn<DyehouseUser>[]>(() => [
    { key: "name", label: "Name", sort: r => r.name, filter: { kind: "text", value: r => `${r.name} ${r.email}` } },
    { key: "job", label: "Job", sort: jobLabel, filter: { kind: "multi", value: jobLabel } },
    { key: "access", label: "Can open", sort: accessLabel, filter: { kind: "multi", value: accessLabel } },
    { key: "department", label: "Department", sort: r => r.department, filter: { kind: "multi", value: r => r.department || "None" } },
    { key: "status", label: "Status", sort: r => r.status },
  ], []);
  const view = useListView(shown, COLS, { storageKey: "dyehouse-users", defaultSort: "name" });

  if (session && !isAdmin) return <ListPage><ListPageHeader title="Users" /><p className="px-6 py-4 text-[13px] text-stone-400">Only an admin can set up users.</p></ListPage>;

  return (
    <ListPage>
      <ListPageHeader title="Users" subtitle="Everyone who works in the dye house: their job, and what they can open.">
        <Button icon={Plus} onClick={() => setOpen({ user: null })}>New user</Button>
      </ListPageHeader>
      {!users ? (err ? <p className="px-6 py-4 text-[13px] text-rose-400">{err}</p>
        : <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>
      ) : (
        <>
          {err && <p className="px-6 py-2 text-[13px] text-rose-400">{err}</p>}
          {uncovered.length > 0 && (
            <div className="flex items-center gap-2 flex-wrap px-6 py-2.5 border-b border-stone-800 text-[12px] text-stone-400">
              Jobs with nobody yet:
              {uncovered.map(r => (
                <button key={r} type="button" onClick={() => setOpen({ user: null, job: r })} title={WORK_ROLE_INFO[r].does}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md ring-1 ring-stone-700 bg-stone-900 text-stone-200 hover:ring-stone-500"><Plus size={11} /> {WORK_ROLE_INFO[r].label}</button>
              ))}
            </div>
          )}
          <ListFilterBar label="Users to show" value={tab} onChange={setTab} q={q} onSearch={setQ} placeholder="Search name, email, job…"
            tabs={(["Active", "Inactive", "all"] as const).map(k => ({ key: k, label: k === "all" ? "All" : k, count: found.filter(u => k === "all" || u.status === k).length }))} />
          <ListToolbar lv={view} noun="user" filtered={!!q.trim()} />
          <ListChips lv={view} />
          <ListScroll lv={view} empty="No users here. Try another tab, or clear the search and filters.">
            <table className={listTable}>
              <ListHead lv={view} trailing={1} />
              <tbody>
                {view.rows.map(u => {
                  const own = u.id === me?.id, active = u.status === "Active";
                  // The server refuses another admin's account too; a platform admin may open any.
                  const canSwitch = !own && active && (role === "super_admin" || u.role !== "company_admin");
                  const edit = (t?: UserTab) => setOpen({ user: u, tab: t });
                  return (
                    <tr key={u.id} className={`${listRow()} cursor-pointer`} onClick={e => openRow(e, () => edit())}>
                      <td className="px-2 py-2">
                        <button type="button" onClick={() => edit()} className="text-left text-stone-100 hover:text-sky-400 hover:underline">{u.name}</button>{own && <span className="text-stone-500"> (you)</span>}
                        <div className="text-[11px] text-stone-500">{u.email}</div>
                      </td>
                      <td className={`px-2 py-2 ${u.workRole ? "text-stone-200" : "text-stone-500"}`}>{jobLabel(u)}</td>
                      <td className="px-2 py-2 text-stone-300">{accessLabel(u)}</td>
                      <td className="px-2 py-2 text-stone-300">{u.department || "—"}</td>
                      <td className="px-2 py-2"><span className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${active ? "border-emerald-800/50 text-emerald-400 bg-emerald-500/10" : "border-stone-700 text-stone-500"}`}>{u.status}</span></td>
                      <td className="px-2 py-2">
                        <div className="flex justify-end items-center gap-1.5 whitespace-nowrap">
                          {canSwitch && <Button size="sm" variant="secondary" icon={Eye} disabled={switching !== null} title="See the app exactly as this user does. You can look, not change anything." onClick={() => switchTo(u)}>{switching === u.id ? "Switching…" : "Switch to"}</Button>}
                          <RowMenu label={u.name} items={[
                            { label: "Edit user", icon: Pencil, onClick: () => edit() },
                            !own && { label: "Password", icon: KeyRound, onClick: () => edit("signin") },
                            !own && u.home && active && { label: "Deactivate", icon: UserX, onClick: () => setStatus(u, "Inactive") },
                            !own && u.home && !active && { label: "Activate", icon: UserCheck, onClick: () => setStatus(u, "Active") },
                            !own && { label: "Remove", icon: Trash2, danger: true, onClick: () => remove(u) },
                          ]} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              {view.rows.length > 0 && <ListFoot lv={view} noun="user" trailing={1} />}
            </table>
          </ListScroll>
        </>
      )}
      {open && <UserDrawer user={open.user} firstTab={open.tab} firstJob={open.job} own={!!open.user && open.user.id === me?.id} onClose={() => setOpen(null)} onChanged={load}
        onSaved={(message, type = "success") => { if (open.user?.id === me?.id) refresh(); setOpen(null); setToast({ message, type }); load(); }} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
