// Knowledge (journey 014) lists the owner's knowledge bases, which are folders of files Your Space
// keeps, and creates new ones. A knowledge base's name is fixed once it is created.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { api, errorMessage } from "../apps-api.ts";
import { MoreDetail } from "../components/MoreDetail.tsx";
import { folderName, knowledgeQuery, type KnowledgeBase } from "../knowledge-api.ts";

export function Knowledge() {
  const knowledge = useQuery(knowledgeQuery);
  const list = knowledge.data?.knowledgeBases ?? [];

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
      {knowledge.isPending ? <p className="muted">Loading…</p> : null}
      {knowledge.data && list.length === 0 ? <p className="muted">No knowledge base yet.</p> : null}
      {list.length > 0 ? (
        <ul className="app-list knowledge-list" aria-label="Knowledge bases">
          {list.map((base) => (
            <li key={base.name} data-knowledge={base.name}>
              <strong>{base.title}</strong> <code>{base.name}</code>
              <p>{usedBy(base)}</p>
            </li>
          ))}
        </ul>
      ) : null}
      <Create />
    </main>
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
