from __future__ import annotations

"""Inspect and change one agent's prompt using Core's revision checks."""


def register(verb):
    prompt = verb("agent-prompt")
    prompt.add_argument("agent")
    prompt.add_argument("--because")
    choice = prompt.add_mutually_exclusive_group()
    choice.add_argument("--version", type=int)
    choice.add_argument("--history", action="store_true")
    prompt.add_argument("--before-version", type=int)

    save = verb("agent-prompt-save")
    save.add_argument("agent")
    save.add_argument("--because")
    save.add_argument("--expected", type=int, required=True)
    # Both forms take one source after the agent. With --notebook it is an item id.
    save.add_argument("--notebook", action="store_true")
    save.add_argument("text", metavar="TEXT|-|ITEM")
    save.add_argument("--notebook-revision", type=int)
    save.add_argument("--operation")


class AgentPromptVerbs:
    def _prompt_history(self, versions, before):
        for entry in versions:
            what = entry["source_kind"]
            if entry.get("because_message_id"):
                what += " on " + entry["because_message_id"]
            self.out.plain(f'  v{entry["version"]}  {entry["editor_name"]} ({entry["editor_id"]})  {what}')
        if before is not None:
            self.out.plain(f"Earlier versions available with --before-version {before}")

    def do_agent_prompt(self):
        opts = self.options
        args = {"actor_id": opts.agent}
        if opts.before_version is not None:
            if not opts.history:
                self.refuse("INVALID_ARGUMENT", "Use --before-version with --history")
            args["cursor"] = opts.before_version
        if opts.because is not None:
            if opts.history:
                self.refuse("INVALID_ARGUMENT", "Use --history without --because")
            args["because_message_id"] = opts.because
        if opts.history:
            history = self.view("agent_prompt_history", args)
            if not history["items"]:
                self.out.plain("No earlier prompts")
            self._prompt_history(history["items"], history["next_cursor"])
            return
        if opts.version is not None:
            args["version"] = opts.version
        result = self.view("agent_prompt", args)
        prompt = result["prompt"]
        if prompt is None:
            self.out.plain("No saved prompt (v0)")
        else:
            self.out.plain(f'v{prompt["version"]} by {prompt["editor_id"]} (current v{result["current_version"]})')
            self.out.plain(prompt["body"])

    def do_agent_prompt_save(self):
        opts = self.options
        if opts.notebook != (opts.notebook_revision is not None):
            self.refuse("INVALID_ARGUMENT", "Use --notebook ITEM and --notebook-revision N together")
        if opts.notebook:
            args = {"notebook": {"item_id": opts.text, "revision": opts.notebook_revision}}
        else:
            args = {"body": self.text()}
        if opts.because is not None:
            args["because_message_id"] = opts.because
        result = self.command("agent_prompt.save", {"actor_id": opts.agent}, args,
                              {"prompt_revision": opts.expected}, opts.operation)
        self.out.plain(f'Saved prompt v{result["version"]} for {opts.agent}')
