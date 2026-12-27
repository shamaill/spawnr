# Student test

This test shows whether Spawnr helps a reviewer to find problems. It needs real people. **The results are empty until they have done it. Never fill in invented results.**

## The six PRs

Some of them have a hidden bug. Do not tell the testers which ones or how many.

| PR | Title |
| --- | --- |
| [#3](https://github.com/shamaill/food-delivery-demo/pull/3) | Show the number of dishes on the Orders page |
| [#4](https://github.com/shamaill/food-delivery-demo/pull/4) | Sort the menu by price |
| [#5](https://github.com/shamaill/food-delivery-demo/pull/5) | Add a note for the kitchen to an order |
| [#6](https://github.com/shamaill/food-delivery-demo/pull/6) | Save all dishes of an order with one query |
| [#7](https://github.com/shamaill/food-delivery-demo/pull/7) | Add a delivery fee of Rs 150 |
| [#8](https://github.com/shamaill/food-delivery-demo/pull/8) | Move the sum of the prices into its own function |

Do not merge or close them. The answers are not in this repository, because the testers could find them. The project owner has them.

## Before the test

1. Choose at least four students who did not work on Spawnr.
2. Give each one write access to `food-delivery-demo` on GitHub: Settings > Collaborators. Without it, Spawnr does not show them the project.
3. Run `npm run aws:start`.
4. At most 3 PRs run at the same time. For each PR the tester needs, open its page and choose "Start again". Delete the copies of the others.
5. Two testers must not use the same PR at the same time, because they would share its databases.

## The test

Each tester reviews all six PRs: three with Spawnr, and three only with the code on GitHub. Half of the testers use Spawnr for #3, #4 and #6, the others for #5, #7 and #8. So every PR is reviewed in both ways.

Say only this:

> "Please review this pull request. Does it do what its description says, and nothing else? Tell me when you have decided. You have at most 10 minutes."

Do not help. Write down the time, what they decided and what they say. Before the next tester, choose "Reset data".

## Results

| Tester | PR | With Spawnr? | Minutes | Said there is a problem? | Which problem? |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

After the last PR, ask each tester:

| Tester | What was unclear? | What was useful? | Would you use it? (1 to 5) |
| --- | --- | --- | --- |
| | | | |

## The setup guide

One person who has never seen Spawnr follows "Set it up on your computer" in the `README.md`, without help.

| Person | Date | Finished? | Minutes | Where did they stop? |
| --- | --- | --- | --- | --- |
| | | | | |

Correct the guide at every place where the person stopped.
