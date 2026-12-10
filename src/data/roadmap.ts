// Project milestones shown on the home page. Edit freely; status drives the badge.
// Dates for the quadruped items come from the Go2 soccer repo's git history.
export type MilestoneStatus = "done" | "now" | "next" | "proposed";

export interface Milestone {
  title: string;
  detail: string;
  status: MilestoneStatus;
  when?: string;
}

export const ROADMAP: Milestone[] = [
  {
    title: "Soccer env in PufferLib Ocean",
    detail: "Top-down soccer in C with self-play support: discrete steer and throttle per player, first to 2 goals. Team size is a compile-time constant, five by default.",
    status: "done",
  },
  {
    title: "Go2 2v2 self-play in Isaac Sim",
    detail: "Four Unitree Go2s, one shared policy, direct joint control, team curriculum (ADR) and self-play against a lagged copy.",
    status: "done",
    when: "Oct 2026",
  },
  {
    title: "Contact sensing for fouls",
    detail: "Filtered robot-to-robot contact sensors, and a floor-contact check for any part but the feet. Both are charged in training.",
    status: "done",
    when: "Oct–Nov 2026",
  },
  {
    title: "This site",
    detail: "PufferFootball 11v11 in the browser with a house-bot ladder and verified replays, plus Isaac Sim match recordings for the quadruped track.",
    status: "done",
    when: "Nov 2026",
  },
  {
    title: "PPO self-play baseline",
    detail: "A trained 11v11 reference policy, published with weights so anyone can start from a team that already plays.",
    status: "next",
  },
  {
    title: "First quadruped ladder round",
    detail: "Every pair of Go2 checkpoints plays both sides with eval_team.py; the results become the quadruped 2v2 ladder.",
    status: "next",
  },
  {
    title: "Ladders open to submissions",
    detail: "Submit a policy, get evaluated against the field each round, and appear on the tables with confidence intervals.",
    status: "next",
  },
  {
    title: "Rules v1",
    detail: "Settle what a quadruped foul costs and where the contact limits sit, then freeze the rules after comment.",
    status: "proposed",
  },
];
