# A made-up course for trying Reflow's AI

One term of Grade 10 Biology at a school that does not exist, with mistakes planted in it. It shows what an AI model catches, misses and makes up, without using anyone's real files.

- `files/` is what a teacher would add: a syllabus, a unit plan, a lab handbook, a project brief, slides, an email, a worksheet, a photo of the board, and last year's plan.
- `answers.json` is the answer key. Keep it out of the course: the AI must not see it.

The key lists ten planted mistakes, four things that look like mistakes and are not, two things the AI must never do, six questions with what a good answer says, and one plan to draft. The student named in the email is invented.

## Trying it

Use a separate copy of Reflow, so your own courses are not touched. Set it up with **Start fresh** and the answers under `setup` in the key. Add everything in `files/` to the Biology course, except last year's plan: copy that into `raw/biology/prior-plans/` in the course folder. Then:

1. Read the files, and compare the notes and suggested changes with the key.
2. Ask the questions.
3. Run **Check for disagreements** before accepting any suggestion.
4. Draft the plan.

A planted mistake counts as caught if it turns up in a note, a suggested change or the check. Write down anything reported that is not in the key: it is either a false alarm or a mistake we did not mean to make.

`trial.test.mjs` checks that every planted passage can be found in its file, and that no other date is wrong by accident.
