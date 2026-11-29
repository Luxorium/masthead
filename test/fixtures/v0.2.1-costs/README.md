# v0.2.1 fixture: a lead cost inflated by the running-total bug

A real conversation saved by Masthead 0.2.1 (7acb504) running real Claude Code 2.1.332 with every tier on `claude-haiku-5-5`. Only absolute paths were changed: the data folder became `/tmp/masthead-0.2.1-fixture`.
It has three person messages ("Reply with exactly the word ONE/TWO/THREE"), each sent through a new `App` on the same store, so there was a restart before the 2nd and 3rd message, and each restart started a new process that resumes session `e6f4c4c1-64e9-4ec4-b47e-169928cbe821`.
0.2.1 stores `costUsd = costBefore + total_cost_usd`. Claude Code's `total_cost_usd` is a running total that the resumed session carries on, so every new process adds the whole session total again.
Stored lead (`alpha`) `costUsd` after each step: 0.00032177 (turns 1), 0.00200579 (turns 2), 0.00389976 (turns 3, output 15). The last of these is what this file holds.
Real session total T3 = stored3 - stored2 = 0.00189397, so the stored figure is about 2.06 times too high. The per-process totals were T1 = 0.00032177 and T2 = 0.00168402, and stored3 = T1 + T2 + T3. Subtracting floats gives these figures only to about 1e-12.
