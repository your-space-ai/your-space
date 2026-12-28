// Knowledge (journey 014) lists the owner's knowledge bases, which are folders of files Your Space
// keeps, and creates new ones. A knowledge base's name is fixed once it is created.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, errorMessage } from "../apps-api.ts";
import { GoogleDriveConnection } from "../components/GoogleDriveConnection.tsx";
import { MoreDetail } from "../components/MoreDetail.tsx";
import { folderName, knowledgeQuery, type KnowledgeBase } from "../knowledge-api.ts";

export function Knowledge() {
  const knowledge = useQuery(knowledgeQuery);
  const list = knowledge.data?.knowledgeBases ?? [];
  const [confirmationError, setConfirmationError] = useState("");

  return (
    <main className="page" data-state="knowledge">
      <h1>Knowledge</h1>
      <p className="muted">
        Folders of files that you can share with your apps.{" "}
        <MoreDetail label="About knowledge bases">
          Each knowledge base is a folder with a name. Your Space stores its files on this machine, apart from any app, so removing an app never
          removes them. You share one with an app on that app's page. The app then reads and writes its files like any other folder.
        </MoreDetail>
      </p>
      {knowledge.isError ? (
        <p className="notice error" role="alert">
          {errorMessage(knowledge.error)}
        </p>
      ) : null}
      {confirmationError ? <p className="notice error" role="alert">{confirmationError}</p> : null}
      {knowledge.isPending ? <p className="muted">Loading…</p> : null}
      {knowledge.data && list.length === 0 ? <p className="muted">No knowledge base yet.</p> : null}
      {list.length > 0 ? (
        <ul className="app-list knowledge-list" aria-label="Knowledge bases">
          {list.map((base) => (
            <Item key={base.deletionTag} base={base} onConfirmationError={setConfirmationError} />
          ))}
        </ul>
      ) : null}
      <Create />
      <GoogleDriveConnection />
    </main>
  );
}

/** One knowledge base in the list, with its title's editor and its deletion. */
function Item({ base, onConfirmationError }: { base: KnowledgeBase; onConfirmationError: (message: string) => void }) {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"shown" | "renaming" | "deleting">("shown");
  const [title, setTitle] = useState(base.title);
  const [typed, setTyped] = useState("");
  const deleteButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (mode === "shown" && returnFocus.current) {
      deleteButton.current?.focus();
      returnFocus.current = false;
    }
  }, [mode]);
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["knowledge"] });
    // An app's page shows its knowledge bases by title, and a deletion takes one from apps.
    void queryClient.invalidateQueries({ queryKey: ["apps"] });
  };
  const done = async () => {
    setMode("shown");
    setTyped("");
    await refresh();
  };
  const rename = useMutation({ mutationFn: () => api("PATCH", `/api/knowledge/${base.name}`, { title: title.trim() }), onSuccess: done });
  const remove = useMutation({ mutationFn: () => api("DELETE", `/api/knowledge/${base.name}`, { confirm: typed, deletionTag: base.deletionTag }), onSuccess: done, onError: async (error) => {
    if (error instanceof ApiError && error.code === "stale_confirmation") {
      onConfirmationError(error.message);
      setMode("shown");
      setTyped("");
    }
    await refresh();
  } });
  const show = (next: "shown" | "renaming" | "deleting") => {
    returnFocus.current = mode === "deleting" && next === "shown";
    onConfirmationError("");
    rename.reset();
    remove.reset();
    setTitle(base.title);
    setTyped("");
    setMode(next);
  };

  return (
    <li data-knowledge={base.name}>
      <strong>{base.title}</strong> <code>{base.name}</code>
      <p>{usedBy(base)}</p>
      <DriveSync base={base} />
      {mode === "shown" ? (
        <div className="actions">
          <button type="button" className="secondary" onClick={() => show("renaming")}>
            Rename
          </button>
          <button ref={deleteButton} type="button" className="secondary danger-outline" onClick={() => show("deleting")}>
            Delete
          </button>
        </div>
      ) : null}
      {mode === "renaming" ? (
        <form
          aria-label={`Rename ${base.title}`}
          onSubmit={(event) => {
            event.preventDefault();
            rename.mutate();
          }}
        >
          <label>
            New title
            <small>The name, {base.name}, stays the same, so nothing changes in your apps.</small>
            <input value={title} required maxLength={80} autoComplete="off" disabled={rename.isPending} onChange={(event) => setTitle(event.target.value)} />
          </label>
          {rename.isError ? (
            <p className="notice error" role="alert">
              {errorMessage(rename.error)}
            </p>
          ) : null}
          <div className="actions">
            <button type="submit" disabled={!title.trim() || rename.isPending}>
              Save title
            </button>
            <button type="button" className="secondary" onClick={() => show("shown")}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}
      {mode === "deleting" ? (
        <div role="alertdialog" aria-labelledby={`delete-${base.name}`} className="confirm">
          <p id={`delete-${base.name}`}>
            Delete {base.title}? Its files are deleted from this machine and can't be brought back.
            {base.apps.length > 0
              ? ` It is shared with ${base.apps.map((app) => app.title).join(", ")}. Your Space takes it away from ${base.apps.length === 1 ? "that app" : "those apps"} first, which restarts the parts that use it.`
              : ""}
          </p>
          <label>
            Type {base.name} to confirm
            <input value={typed} autoComplete="off" disabled={remove.isPending} onChange={(event) => setTyped(event.target.value)} />
          </label>
          {remove.isError ? (
            <p className="notice error" role="alert">
              {errorMessage(remove.error)}
            </p>
          ) : null}
          <div className="actions">
            <button type="button" className="danger" onClick={() => remove.mutate()} disabled={typed !== base.name || remove.isPending}>
              {remove.isPending ? "Deleting…" : "Delete knowledge base"}
            </button>
            <button type="button" className="secondary" autoFocus onClick={() => show("shown")}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** When a knowledge base last synced, in the owner's own time. */
function syncedAt(at: string | null): string {
  return at ? new Date(at).toLocaleString() : "not yet";
}

/** A knowledge base's sync with a Google Drive folder. What a sync does is rclone's, so the page shows rclone's own words. */
function DriveSync({ base }: { base: KnowledgeBase }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<"closed" | "connecting" | "resyncing" | "disconnecting">("closed");
  const [folder, setFolder] = useState("");
  const path = `/api/knowledge/${base.name}/sync`;
  const done = async () => {
    setOpen("closed");
    setFolder("");
    await queryClient.invalidateQueries({ queryKey: ["knowledge"] });
  };
  const connect = useMutation({ mutationFn: () => api("PUT", path, { folder: folder.trim() }), onSuccess: done });
  const run = useMutation({ mutationFn: (resync: boolean) => api("POST", path, resync ? { resync: true } : {}), onSuccess: done });
  const disconnect = useMutation({ mutationFn: () => api("DELETE", path, {}), onSuccess: done });
  const resyncButton = useRef<HTMLButtonElement>(null);
  const disconnectButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<"resyncing" | "disconnecting" | null>(null);
  useLayoutEffect(() => {
    if (open !== "closed" || !returnFocus.current) return;
    (returnFocus.current === "resyncing" ? resyncButton : disconnectButton).current?.focus();
    returnFocus.current = null;
  }, [open]);
  const show = (next: typeof open) => {
    if (next === "closed" && (open === "resyncing" || open === "disconnecting")) returnFocus.current = open;
    connect.reset();
    run.reset();
    disconnect.reset();
    setOpen(next);
  };
  const failed = connect.error ?? run.error ?? disconnect.error;
  const sync = base.sync;

  if (!sync) {
    return open === "connecting" ? (
      <form
        aria-label={`Sync ${base.title} with Google Drive`}
        onSubmit={(event) => {
          event.preventDefault();
          connect.mutate();
        }}
      >
        <label>
          Link of the Google Drive folder
          <small>Open the folder in Google Drive and copy the address. Give each knowledge base a folder of its own.</small>
          <input value={folder} required autoComplete="off" placeholder="https://drive.google.com/drive/folders/…" disabled={connect.isPending} onChange={(event) => { connect.reset(); setFolder(event.target.value); }} />
        </label>
        <p className="muted small">Back up both folders before connecting. The first sync copies both ways. If the same file differs, the newer copy overwrites the older copy.</p>
        {connect.isError ? (
          <p className="notice error" role="alert">
            {errorMessage(connect.error)}
          </p>
        ) : null}
        <div className="actions">
          <button type="submit" disabled={!folder.trim() || connect.isPending}>
            {connect.isPending ? "Connecting…" : "Connect"}
          </button>
          <button type="button" className="secondary" onClick={() => show("closed")}>
            Cancel
          </button>
        </div>
      </form>
    ) : (
      <div className="actions">
        <button type="button" className="secondary" onClick={() => show("connecting")}>
          Sync with Google Drive
        </button>
      </div>
    );
  }

  return (
    <div data-sync={sync.running ? "running" : (sync.result ?? "waiting")}>
      <p>
        {sync.running ? "Syncing with Google Drive now. " : "Syncs with a Google Drive folder. "}
        Last synced {syncedAt(sync.lastSyncedAt)}.{" "}
        <MoreDetail label="About this sync">
          Your Space syncs about once a minute, both ways, with rclone. Files changed on both sides are both kept, and the copy from Drive gets
          a numbered suffix such as .conflict1. A sync stops when more than half the tracked entries were deleted on one side. Folders count too.
        </MoreDetail>
      </p>
      {sync.result === "failed" && !sync.running ? (
        <p className="notice error" role="status">
          The last sync didn't finish. rclone said: <span data-sync-message>{sync.message}</span>
        </p>
      ) : null}
      {open === "resyncing" ? (
        <div role="alertdialog" aria-labelledby={`resync-${base.name}`} className="confirm">
          <p id={`resync-${base.name}`}>
            Resync {base.title}? It copies both ways and removes no file, so a file deleted on one side comes back from the other. Where both
            sides have different copies of a file, the newer copy replaces the older one, and Your Space keeps no copy of the one replaced here.
          </p>
          <div className="actions">
            <button type="button" onClick={() => run.mutate(true)} disabled={run.isPending}>
              Resync
            </button>
            {/* The confirmation takes the focus when it opens, on the choice that changes nothing. */}
            <button type="button" className="secondary" autoFocus onClick={() => show("closed")}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {open === "disconnecting" ? (
        <div role="alertdialog" aria-labelledby={`disconnect-${base.name}`} className="confirm">
          <p id={`disconnect-${base.name}`}>Stop syncing {base.title} with Google Drive? The files here and in Drive stay as they are.</p>
          <div className="actions">
            <button type="button" onClick={() => disconnect.mutate()} disabled={disconnect.isPending}>
              Disconnect
            </button>
            <button type="button" className="secondary" autoFocus onClick={() => show("closed")}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {open === "closed" ? (
        <div className="actions">
          <button type="button" className="secondary" onClick={() => { disconnect.reset(); run.mutate(false); }} disabled={run.isPending || sync.running}>
            Sync now
          </button>
          <button type="button" ref={resyncButton} className="secondary" onClick={() => show("resyncing")}>
            Resync
          </button>
          <button type="button" ref={disconnectButton} className="secondary" onClick={() => show("disconnecting")}>
            Disconnect from Drive
          </button>
        </div>
      ) : null}
      {failed ? (
        <p className="notice error" role="alert">
          {errorMessage(failed)}
        </p>
      ) : null}
    </div>
  );
}

function usedBy(base: KnowledgeBase) {
  if (base.apps.length === 0) return "Not shared with any app yet.";
  return (
    <>
      Shared with{" "}
      {base.apps.map((app, i) => (
        <span key={app.name}>
          {i > 0 ? ", " : null}
          <Link to="/apps/$name" params={{ name: app.name }}>
            {app.title}
          </Link>
        </span>
      ))}
    </>
  );
}

function Create() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  // A name can't end with a dash, and the field allows one while the owner is still typing.
  const folder = name.replace(/-+$/, "");
  const create = useMutation({
    mutationFn: () => api("POST", "/api/knowledge", { name: folder, ...(title.trim() ? { title: title.trim() } : {}) }),
    onSuccess: async () => {
      setName("");
      setTitle("");
      await queryClient.invalidateQueries({ queryKey: ["knowledge"] });
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <section className="card" aria-labelledby="create-knowledge-heading">
      <h2 id="create-knowledge-heading">New knowledge base</h2>
      <form onSubmit={onSubmit}>
        <label>
          Name
          <small>The folder's name. It can't change later. Use lower-case letters, digits and dashes.</small>
          <input
            value={name}
            required
            maxLength={40}
            autoComplete="off"
            placeholder="course-notes"
            disabled={create.isPending}
            onChange={(event) => {
              // An error is about what was sent, so it goes once the form changes.
              if (create.isError) create.reset();
              setName(folderName(event.target.value));
            }}
          />
        </label>
        <label>
          Title
          <small>Optional. What Your Space shows in its lists.</small>
          <input
            value={title}
            maxLength={80}
            autoComplete="off"
            placeholder="Course notes"
            disabled={create.isPending}
            onChange={(event) => {
              if (create.isError) create.reset();
              setTitle(event.target.value);
            }}
          />
        </label>
        {create.isError ? (
          <p className="notice error" role="alert">
            {errorMessage(create.error)}
          </p>
        ) : null}
        <div>
          <button type="submit" disabled={!folder || create.isPending}>
            {create.isPending ? "Creating…" : "Create"}
          </button>
        </div>
      </form>
    </section>
  );
}
