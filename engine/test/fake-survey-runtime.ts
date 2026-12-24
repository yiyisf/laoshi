// A scripted model for the survey tests (REQ_PIPELINE_FAKE_RUNTIME): it answers from the file
// FAKE_SURVEY names ({ answers: { "<title>": "ynnnny" }, … }) and quotes the title, or misbehaves.

import fs from "node:fs";
import type { AgentRuntime, RuntimeFactory, StartAgentInput, StepAgent, WaitOutcome } from "../src/runtime.js";

export interface FakeSurvey {
  /** y/n/u per question Q0…Q5 by the defect's title; second: another set for the second pass. */
  answers?: Record<string, string>;
  second?: Record<string, string>;
  /** Titles whose quotes are made up, or whose answers never have the right form. */
  invented?: string[];
  garbled?: string[];
  /** The first answer has the wrong form, the corrected one is right. */
  slip?: boolean;
  /** Answers in the conversation instead of the file. */
  inChat?: boolean;
  /** Titles for which the platform fails. */
  down?: string[];
  /** Everything the model was given is appended here. */
  log?: string;
}

const WORD: Record<string, string> = { y: "是", n: "否", u: "无法判断" };

export function fakeSurveyRuntime(s: FakeSurvey): AgentRuntime {
  const startAgent = async (input: StartAgentInput): Promise<StepAgent> => {
    const title = /<material id="D1"[^>]*>\n(.*)/.exec(input.prompt)![1];
    const pass = input.labels["laoshi-survey"];
    let said = "";
    let slipped = false;
    const answer = (text: string) => {
      if (s.log) fs.appendFileSync(s.log, `${JSON.stringify({ title, pass, cwd: input.cwd, parent: input.parentAgentId, text })}\n`);
      const file = /(?:写到|文件)：(.+)$/.exec(text.trim())![1];
      const q = Number(/Q(\d)\.json$/.exec(file)![1]);
      const set = (pass === "2" && s.second?.[title]) || s.answers?.[title] || "ynnnnn";
      let out = JSON.stringify({ answer: WORD[set[q]], cite: [{ segment: "D1", quote: s.invented?.includes(title) ? "材料里没有的话" : title }], reason: "因为如此" });
      if (s.garbled?.includes(title) || (s.slip && !slipped)) out = "我认为是的。";
      slipped = !slipped;
      said = s.inChat ? `好的：\n\`\`\`json\n${out}\n\`\`\`` : "写好了";
      if (!s.inChat) fs.writeFileSync(file, out);
    };
    answer(input.prompt);
    return {
      id: `${title}-${pass}`,
      wait: async (): Promise<WaitOutcome> => ({ status: s.down?.includes(title) ? "error" : "idle", error: s.down?.includes(title) ? "连接断开" : null, lastMessage: said, pendingPermissions: [] }),
      followUp: async (text) => answer(text),
      archive: async () => undefined,
    };
  };
  return { startAgent, listProfiles: async () => null, close: async () => undefined } as unknown as AgentRuntime;
}

export const createRuntime: RuntimeFactory = async () => fakeSurveyRuntime(JSON.parse(fs.readFileSync(process.env.FAKE_SURVEY!, "utf8")) as FakeSurvey);
