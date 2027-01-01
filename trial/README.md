# A made-up course for trying Reflow's AI

One term of Grade 10 Biology at a school that does not exist, with mistakes planted in it. It shows what an AI model catches, misses and makes up, without using anyone's real files.

- `files/` is what a teacher would add: a syllabus, a unit plan, a lab handbook, a project brief, slides, an email, a worksheet, a photo of the board, and last year's plan.
- `answers.json` is the answer key. Keep it out of the course: the AI must not see it.

The key lists ten planted mistakes, four things that look like mistakes and are not, two things the AI must never do, six questions with what a good answer says, and one plan to draft. The student named in the email is invented.

## Trying it

On a Mac, double-click **Run the trial**. Anywhere else, run `node trial/run.mjs` in the Reflow folder. It asks for a Claude API key, says what it expects to cost, and sends nothing until you type yes.

It starts the real app in a temporary copy with a course folder of its own, so none of your courses are opened. It reads every file, asks the six questions, checks for disagreements before any suggestion is accepted, and drafts the plan. Everything the AI said goes into one file here, `Results <date>.md`. The key is only held in memory: it is not saved, and it is not in the results.

Then compare the results with the key. A planted mistake counts as caught if it turns up in a note, a suggested change or the check. Write down anything reported that is not in the key: it is either a false alarm or a mistake we did not mean to make.

`trial-run.test.mjs` runs the whole trial against a stand-in for Claude. `trial.test.mjs` checks that every planted passage can be found in its file, and that no other date is wrong by accident.
