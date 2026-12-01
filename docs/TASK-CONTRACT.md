# Task contract

Every render is a task with its own folder. Nothing is shared between two tasks.

## Where a task lives

    data/tasks/<taskId>/
      task.json      the state record (the only source of truth for state)
      project.json   the timeline exactly as submitted
      props.json     the props handed to Remotion
      render.log     stdout and stderr of the render
      out/video-<ratio>.mp4

`taskId` looks like `t-20261201-034500-a1b2`.

## Who owns what

| Thing | Owner | Rule |
| --- | --- | --- |
| Creating a task | any caller (CLI, editor, MCP) | writes `queued` and stops there |
| Claiming a task | the worker | takes a `claim.lock` in the task folder; a task is only ever claimed once |
| Moving to `running` | the worker | sets `workerPid`, `startedAt`, `heartbeat` |
| Progress | the worker | writes `progress` 0-99 and a `heartbeat` at most once a second |
| `done` | the worker | only when Remotion exited 0 **and** the output file exists and is larger than 0 bytes |
| `failed` | the worker | with `error.code` and the last lines of the render log |
| `stopped` | the worker, on start-up or by the reader | a task whose worker is gone (crash, sleep, shutdown) |
| Everything else | nobody | no tool or UI writes a state directly |

## States

    queued -> running -> done
                      -> failed
                      -> stopped   (worker lost; the file may be missing or partial)

`stopped` is never shown as running and never shown as done. The reader can re-queue a
stopped task, which creates a new task id; the old folder is kept for inspection.

## Recovery

- On start-up the worker marks every `running` task with a dead pid or a heartbeat older
  than 60 s as `stopped` with `error.code = WORKER_LOST`.
- A second worker refuses to start while a live worker holds `data/worker.json`.
- A task's `claim.lock` makes a double claim impossible even if two workers race.

## Output truth

The UI may only say a video is ready when `state === "done"` and the file exists. If the
worker is not running, the editor says the render is offline and does not queue anything.
