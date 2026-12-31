import type { ChatMessage } from "../../models.js";
/** Preserve out-of-band scan notices atomically when generation saves its snapshot. */
export function historyWithSecurityNotices(history: ChatMessage[]) {
  return {
    $concatArrays: [
      { $literal: history },
      {
        $filter: {
          input: { $ifNull: ["$chatHistory", []] },
          as: "notice",
          cond: {
            $and: [
              { $eq: ["$$notice.role", "assistant"] },
              {
                $regexMatch: {
                  input: {
                    $convert: {
                      input: "$$notice.stepId",
                      to: "string",
                      onError: "",
                      onNull: "",
                    },
                  },
                  regex:
                    "^security-[a-f0-9-]{36}-(accepted|completed|failed|interrupted)$",
                },
              },
              {
                $not: [
                  {
                    $in: [
                      "$$notice.stepId",
                      {
                        $literal: history.map((m) => m.stepId).filter(Boolean),
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
    ],
  };
}
