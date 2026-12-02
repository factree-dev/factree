// Real progress, not a guess: the session's own todo list, counted.
// Claude Code plans with TodoWrite (whole list each time) or TaskCreate/TaskUpdate (increments).

export interface PlanProgress {
  done: number;
  total: number;
  active?: string;
}

interface Todo {
  content?: string;
  activeForm?: string;
  status?: string;
}

export class PlanTracker {
  private created = 0;
  private readonly completed = new Set<string>();
  private readonly deleted = new Set<string>();
  private active: string | undefined;

  /** Feed a tool call that is about to run; returns the new progress if it changed the plan. */
  observe(tool: string, input: unknown): PlanProgress | null {
    const fields = (input ?? {}) as Record<string, unknown>;
    if (tool === 'TodoWrite' && Array.isArray(fields.todos)) {
      const todos = fields.todos as Todo[];
      const current = todos.find((todo) => todo.status === 'in_progress');
      return {
        done: todos.filter((todo) => todo.status === 'completed').length,
        total: todos.length,
        active: current?.activeForm ?? current?.content,
      };
    }
    if (tool === 'TaskCreate') {
      this.created += 1;
      return this.progress();
    }
    if (tool === 'TaskUpdate' && typeof fields.taskId === 'string') {
      if (fields.status === 'completed') this.completed.add(fields.taskId);
      else if (fields.status === 'deleted') this.deleted.add(fields.taskId);
      else if (fields.status === 'pending' || fields.status === 'in_progress') this.completed.delete(fields.taskId);
      else return null;
      if (fields.status === 'in_progress' && typeof fields.activeForm === 'string') this.active = fields.activeForm;
      return this.progress();
    }
    return null;
  }

  private progress(): PlanProgress {
    const done = [...this.completed].filter((id) => !this.deleted.has(id)).length;
    const total = Math.max(this.created - this.deleted.size, done);
    return { done, total, active: this.active };
  }
}
