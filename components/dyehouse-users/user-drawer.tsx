"use client";

/** One user of the dye house: details, job and access, and how they sign in. Same shape as the person drawer in Resource Management. */

import { useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui";
import { useData } from "@/components/data-provider";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import type { DyehouseUser } from "@/components/dyehouse-users/list";
import { ACCESS_INFO, accessChoices, accessFor, accessOf, areasFor, jobPreset, type UserAccess } from "@/lib/dyeing/user-access";
import { workOf } from "@/lib/dyeing/job-duties";
import { WORK_ROLES, WORK_ROLE_INFO, isWorkRole, type WorkRole } from "@/lib/dyeing/work-roles";

export type UserTab = "details" | "access" | "signin";
const TABS: { key: UserTab; label: string }[] = [{ key: "details", label: "Details" }, { key: "access", label: "Job and access" }, { key: "signin", label: "Sign-in" }];
const MIN_PASSWORD = 8;

async function send(method: "POST" | "PATCH", url: string, body: unknown): Promise<{ error: string | null; data: any }> {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const data = await res?.json().catch(() => null);
  return { error: res?.ok ? null : data?.error || "Could not save. Try again.", data };
}

export function UserDrawer({ user, firstTab, firstJob, own, onClose, onChanged, onSaved }: {
  user: DyehouseUser | null; firstTab?: UserTab; firstJob?: WorkRole; own: boolean;
  onClose: () => void; onChanged: () => void; onSaved: (message: string, type?: string) => void;
}) {
  const { orgSettings } = useData();
  const startJob = user ? (isWorkRole(user.workRole) ? user.workRole : null) : firstJob ?? null;
  const startAccess = user ? accessOf(user) : null;
  const [tab, setTab] = useState<UserTab>(firstTab ?? "details");
  const [name, setName] = useState(user?.name ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [department, setDepartment] = useState(user?.department ?? "");
  const [job, setJob] = useState<WorkRole | null>(startJob);
  // Null only for a role from outside the dye house, which stays as it is until something is chosen here.
  const [access, setAccess] = useState<UserAccess | null>(user ? startAccess : accessFor(startJob, null));
  const [picked, setPicked] = useState<UserAccess | null>(null);
  // A job's role as it is stored: an admin may have adjusted it in Settings, Roles.
  const [roles, setRoles] = useState<{ preset: string | null; modules: any }[]>([]);
  useEffect(() => { fetch("/api/org/roles").then(r => r.json()).then(d => setRoles(Array.isArray(d?.roles) ? d.roles : [])).catch(() => {}); }, []);
  const [invite, setInvite] = useState(true);
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  const accessChanged = !user || access !== startAccess || job !== startJob;
  function pickJob(next: WorkRole | null) {
    setJob(next);
    // From what was chosen on purpose, never from what an earlier job happened to need: that is how access would widen unnoticed.
    if (!own && (access || !user)) setAccess(accessFor(next, picked ?? startAccess));
  }
  const stop = (message: string, at: UserTab) => { setErr(message); setTab(at); };

  async function save() {
    setErr("");
    if (!name.trim()) return stop("Give a name.", "details");
    if (!user) {
      if (!/.+@.+\..+/.test(email.trim())) return stop("Give a sign-in email.", "details");
      if (!invite && password.length < MIN_PASSWORD) return stop(`The password needs at least ${MIN_PASSWORD} characters.`, "signin");
      setSaving(true);
      const r = await send("POST", "/api/org/users", { name: name.trim(), email: email.trim(), access, workRole: job, ...(invite ? { invite: true } : { password }) });
      if (r.error) { setSaving(false); setErr(r.error); return; }
      const extra = department.trim() ? await send("PATCH", "/api/org/users", { userId: r.data.id, name: r.data.name, department: department.trim() }) : null;
      setSaving(false);
      if (r.data.attached) return onSaved(`${r.data.name} already had a login and is added. Their password stays the same.`);
      if (r.data.invited === false) return onSaved(`${name.trim()} is added, but the invitation email could not be sent. Set a password for them under Password.`, "error");
      if (extra?.error) return onSaved(`${name.trim()} is added, but the department was not saved: ${extra.error}`, "error");
      return onSaved(invite ? `${name.trim()} is added. An invitation is on its way to ${email.trim()}.` : `${name.trim()} is added and can sign in now.`);
    }
    setSaving(true);
    if (name.trim() !== user.name || department.trim() !== (user.department ?? "")) {
      const r = await send("PATCH", "/api/org/users", { userId: user.id, name: name.trim(), department: department.trim() });
      if (r.error) { setSaving(false); return stop(r.error, "details"); }
      onChanged();
    }
    if (accessChanged) {
      const r = await send("PATCH", "/api/org/users", { userId: user.id, workRole: job, ...(own || !access ? {} : { access }) });
      if (r.error) { setSaving(false); return stop(r.error, "access"); }
    }
    setSaving(false);
    onSaved(`${name.trim()} is saved`);
  }

  async function resetPassword(mode: "link" | "set") {
    setErr(""); setNote("");
    if (mode === "set" && password.length < MIN_PASSWORD) { setErr(`The password needs at least ${MIN_PASSWORD} characters.`); return; }
    setSaving(true);
    const r = await send("POST", "/api/org/users/reset-password", { userId: user!.id, mode, ...(mode === "set" ? { password } : {}) });
    setSaving(false);
    if (r.error) { setErr(r.error); return; }
    setPassword("");
    setNote(mode === "link" ? `A link is sent to ${user!.email}. It works for one hour.` : "The new password is set. Tell them in person.");
  }

  const areas = access ? areasFor(access, job, orgSettings?.enabledModules ?? [], job && roles.find(r => r.preset === jobPreset(job))?.modules) : null;
  const passwordField = (
    <Field label={user ? "New password" : "Password"} hint={`At least ${MIN_PASSWORD} characters. Give it to them in person.`}>
      <input type="text" autoComplete="off" className={controlInset} value={password} onChange={e => setPassword(e.target.value)} />
    </Field>
  );

  return (
    <Drawer title={user ? user.name : "New user"} subtitle={user ? "User" : undefined} size="lg" onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} err={err} saveLabel={user ? "Save" : "Add user"} />}>
      <div className="space-y-5">
        <div className="flex gap-1.5 flex-wrap" role="tablist">
          {TABS.filter(t => !(own && t.key === "signin")).map(t => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
              className={tab === t.key
                ? "h-8 px-3 text-[12px] font-medium rounded-md ring-1 ring-stone-600 bg-stone-700 text-stone-100"
                : "h-8 px-3 text-[12px] font-medium rounded-md ring-1 ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200"}>
              {t.label}
            </button>
          ))}
        </div>

        {tab === "details" && (
          <div className="grid grid-cols-2 gap-x-4 gap-y-4">
            <Field label="Name" required className="col-span-2"><input autoFocus={!user} className={controlInset} value={name} onChange={e => setName(e.target.value)} /></Field>
            <Field label="Sign-in email" required={!user} className="col-span-2" hint={user ? "The email cannot be changed. Add a new user if it is wrong." : "Someone without email, or a shared tablet: make one up, such as station1@yourcompany.com, and set the password yourself under Sign-in."}>
              <input type="email" autoComplete="off" className={controlInset} value={email} disabled={!!user} onChange={e => setEmail(e.target.value)} />
            </Field>
            <Field label="Job" hint={job ? WORK_ROLE_INFO[job].does : "Decides their work list and their menu."}>
              <SelectField inset value={job ?? ""} onChange={e => pickJob(isWorkRole(e.target.value) ? e.target.value : null)}>
                <option value="">No single job</option>
                {WORK_ROLES.map(r => <option key={r} value={r}>{WORK_ROLE_INFO[r].label}</option>)}
              </SelectField>
            </Field>
            <Field label="Department"><input className={controlInset} value={department} maxLength={80} onChange={e => setDepartment(e.target.value)} /></Field>
            {access && <p className="col-span-2 text-[12px] text-stone-400">Can open: <span className={access === "all" || access === "admin" ? "text-amber-400" : "text-stone-200"}>{ACCESS_INFO[access].label}</span>. Change it under Job and access.</p>}
          </div>
        )}

        {tab === "access" && (
          <div className="space-y-4">
            <p className="text-[13px] text-stone-300">{job ? <><b className="text-stone-100">{WORK_ROLE_INFO[job].label}</b>. {WORK_ROLE_INFO[job].does}</> : "No single job: they see the whole menu of what they can open."}</p>
            {own ? <p className="text-[12px] text-stone-400">You cannot change your own access. Ask another admin.</p> : (
              <div role="radiogroup" aria-label="What they can open" className="grid sm:grid-cols-2 gap-2.5">
                {accessChoices(job).map(a => (
                  <label key={a} className={`block cursor-pointer rounded-lg border p-3 ${access === a ? "border-primary bg-stone-800" : "border-stone-800 bg-stone-950 hover:border-stone-600"}`}>
                    <span className="flex items-center gap-2 text-[13px] font-medium text-stone-100"><input type="radio" name="access" checked={access === a} onChange={() => { setPicked(a); setAccess(a); }} /> {ACCESS_INFO[a].label}</span>
                    <span className="block text-[12px] text-stone-400 mt-1">{ACCESS_INFO[a].text}</span>
                  </label>
                ))}
              </div>
            )}
            {!access && user && <p className="text-[12px] text-amber-400">This person has the role {user.roleName ?? user.role}, set in Settings. Choosing one above replaces it.</p>}
            {access === "job" && job && (
              <div className="text-[12px]"><div className="text-stone-500 mb-1">What they can do</div>{workOf(job).map(w => <div key={w} className="flex items-center gap-1.5 text-stone-200 py-0.5"><Check size={12} className="text-emerald-400 shrink-0" /> {w[0].toUpperCase() + w.slice(1)}</div>)}
                <p className="mt-2 text-stone-400">They see only their own work list and menu. Anything else is refused, and the message says whose work it is.</p></div>
            )}
            {areas && access !== "job" && (
              <div className="grid sm:grid-cols-2 gap-4 text-[12px]">
                <div><div className="text-stone-500 mb-1">They can open</div>{areas.open.map(n => <div key={n} className="flex items-center gap-1.5 text-stone-200 py-0.5"><Check size={12} className="text-emerald-400 shrink-0" /> {n}</div>)}</div>
                {areas.closed.length > 0 && <div><div className="text-stone-500 mb-1">Screens closed to them</div>{areas.closed.map(n => <div key={n} className="flex items-center gap-1.5 text-stone-400 py-0.5"><X size={12} className="shrink-0" /> {n}</div>)}</div>}
              </div>
            )}
          </div>
        )}

        {tab === "signin" && !user && (
          <div className="space-y-4">
            <div role="radiogroup" aria-label="How they get their password" className="space-y-2 text-[13px] text-stone-200">
              <label className="flex items-center gap-2"><input type="radio" name="how" checked={invite} onChange={() => setInvite(true)} /> Email them a link to set their own password</label>
              <label className="flex items-center gap-2"><input type="radio" name="how" checked={!invite} onChange={() => setInvite(false)} /> Set the password myself</label>
            </div>
            {invite ? <p className="text-[12px] text-stone-400">The link works for 24 hours.</p> : passwordField}
          </div>
        )}
        {tab === "signin" && user && (
          <div className="space-y-5">
            <div className="space-y-2">
              <p className="text-[13px] text-stone-300">Email {user.email} a link to set a new password.</p>
              <Button size="sm" variant="secondary" disabled={saving || user.status !== "Active"} onClick={() => resetPassword("link")}>Send the link</Button>
            </div>
            {user.home ? <div className="space-y-2">{passwordField}<Button size="sm" variant="secondary" disabled={saving || !password} onClick={() => resetPassword("set")}>Set this password</Button></div>
              : <p className="text-[12px] text-stone-400">This account belongs to another organisation, so only they can set its password.</p>}
            {note && <p role="status" className="text-[12px] text-emerald-400">{note}</p>}
          </div>
        )}
      </div>
    </Drawer>
  );
}
