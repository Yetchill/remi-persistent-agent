export type SkillPermission = "SAFE_READ" | "LOCAL_WRITE" | "EXTERNAL";
export type SkillCaller = "user" | "heartbeat";

export type SkillContext = {
  eventId: string;
  caller: SkillCaller;
  agentStep: number;
  userText?: string;
};

export type SkillResult =
  { ok: true; output: unknown } | { ok: false; error: string };

export type Skill = {
  id: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  permission: SkillPermission;
  enabled: boolean;
  execute(
    input: Record<string, unknown>,
    context: SkillContext,
  ): Promise<unknown>;
};

export class SkillRegistry {
  private readonly skills = new Map<string, Skill>();

  constructor(skills: Skill[] = []) {
    for (const skill of skills) this.register(skill);
  }

  register(skill: Skill) {
    if (this.skills.has(skill.id))
      throw new Error(`Duplicate Skill: ${skill.id}`);
    this.skills.set(skill.id, skill);
  }

  setEnabled(id: string, enabled: boolean) {
    const skill = this.skills.get(id);
    if (!skill) return false;
    skill.enabled = enabled;
    return true;
  }

  list(caller?: SkillCaller) {
    return [...this.skills.values()].filter(
      (skill) =>
        skill.enabled &&
        (caller !== "heartbeat" || skill.permission === "SAFE_READ"),
    );
  }

  describe(caller: SkillCaller) {
    return this.list(caller).map((skill) =>
      JSON.stringify({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        inputSchema: skill.inputSchema,
        permission: skill.permission,
      }),
    );
  }

  get(id: string) {
    return this.skills.get(id);
  }

  async execute(
    id: string,
    input: Record<string, unknown>,
    context: SkillContext,
  ): Promise<SkillResult> {
    const skill = this.skills.get(id);
    if (!skill || !skill.enabled) {
      return { ok: false, error: `Skill is unavailable: ${id}` };
    }
    if (context.caller === "heartbeat" && skill.permission !== "SAFE_READ") {
      return {
        ok: false,
        error: `Heartbeat cannot invoke ${skill.permission} Skill: ${id}`,
      };
    }
    try {
      return { ok: true, output: await skill.execute(input, context) };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
