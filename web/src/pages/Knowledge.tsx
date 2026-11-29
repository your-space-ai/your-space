// Knowledge (journey 014): the owner's knowledge bases, folders of files Your Space keeps and gives to
// the apps the owner chooses. Each one's name is its folder in those apps, fixed once it is created.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { api, errorMessage } from "../apps-api.ts";
import { folderName, knowledgeQuery, type KnowledgeBase } from "../knowledge-api.ts";

export function Knowledge() {
  const knowledge = useQuery(knowledgeQuery);
  const list = knowledge.data?.knowledgeBases ?? [];

  return (
    <main className="page" data-state="knowledge">
      <h1>Knowledge</h1>
      <p className="muted">
        Folders of files you give to apps. An app you give a knowledge base finds it as a folder of its own, like{" "}
        <code>/knowledge/course-notes</code>, and reads and writes its files there.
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
  if (base.apps.length === 0) return "Not given to any app yet.";
  return (
    <>
      Used by{" "}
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
  const create = useMutation({
    mutationFn: () => {
      const folder = name.replace(/-+$/, "");
      return api("POST", "/api/knowledge", { name: folder, ...(title.trim() ? { title: title.trim() } : {}) });
    },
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
          <small>Its folder in every app you give it, so it can't change later: lower-case letters, digits and dashes.</small>
          <input
            value={name}
            required
            maxLength={40}
            autoComplete="off"
            placeholder="course-notes"
            // Not while one is being created, whose name and title are cleared when it is.
            disabled={create.isPending}
            onChange={(event) => {
              // An error is about what was sent: it goes once the form changes.
              if (create.isError) create.reset();
              setName(folderName(event.target.value));
            }}
          />
        </label>
        <label>
          Title
          <small>Optional. Defaults to the folder name.</small>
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
          <button type="submit" disabled={!name.replace(/-+$/, "") || create.isPending}>
            {create.isPending ? "Creating…" : "Create"}
          </button>
        </div>
      </form>
    </section>
  );
}
