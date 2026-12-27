# Demo script: the coupon bug in 3 minutes

The story: a developer fixed a coupon that was accepted but never lowered the price. Spawnr shows the app before and after the fix, side by side, and what each version saved in its database.

## Before the defense

Do this at least 15 minutes earlier. Run the commands from the `Spawnr` folder.

1. Plug in the charger, connect to the internet and **keep the lid open**. A closed lid puts the Mac to sleep. Starting the demo and signing in need the internet.
2. Open Docker Desktop and wait until it runs. Close programs you do not need.
3. Start the demo and leave this terminal open:

   ```sh
   npm run demo
   ```

4. Wait for `[demo] Ready`. Then open the address it prints in Chrome: <http://spawnr.localhost:5173/#/prs/1>
5. Sign in with GitHub, if Chrome asks for it. The login lasts 7 days.
6. In a second terminal, restore the test data. This takes about a minute:

   ```sh
   npm run demo:reset
   ```

7. Reload the page. Check that both apps say **Cart (0)** and that no old comparison is shown. If a cart is not empty, open it and choose the minus button next to the item. The cart is a cookie in Chrome, so a reset does not empty it.
8. Make the Chrome window as large as the projector. If the text is still too small, press Cmd and +.

## The demo

### 0:00 The problem (30 seconds)

Show the top of the page.

> "This pull request fixes a coupon. A reviewer normally sees only code. Spawnr started two complete copies of the app: Before, without this pull request, and After, with it. Each has its own database, and both started with the same data."

### 0:30 The same order in both apps (75 seconds)

First on the left in **Before**, then on the right in **After**, do exactly the same:

1. Choose **Karachi Biryani House**.
2. At **Family Biryani**, Rs 1,000, choose **Add**.
3. Choose **Cart (1)**.
4. Type `SAVE10` and choose **Apply**. Both apps say "Coupon SAVE10 accepted."
5. Choose **Place order**.

> "Both versions accept the coupon. But look at the totals: 1,000 on the left and 900 on the right."

### 1:45 What was saved (45 seconds)

Choose **Compare now**. The result appears after a few seconds.

> "Spawnr read both databases. Only one row is different, in the table orders. Before saved discount 0 and total 1000. After saved discount 100 and total 900. So the fix changes what is stored, not only what the page shows."

### 2:30 The end (30 seconds)

> "Spawnr does not say which version is right. It shows the difference, and the reviewer decides on GitHub. When the pull request closes, both copies are deleted automatically."

Do **not** merge or close the pull request.

## To repeat the demo

Run `npm run demo:reset`, or choose **Reset data** on the page. Both take about a minute. Then check the carts again.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| The page does not open | Look at the terminal of `npm run demo`. If it has stopped, run it again |
| An app shows an error or no restaurants | Run `npm run demo` in a second terminal. It checks both copies and repairs them if needed |
| The totals or the compared rows are not as above | The actions were not the same in both apps. Reset and repeat |
| "Cannot connect to the Docker daemon" | Open Docker Desktop, wait, and run `npm run demo` again |
| Chrome asks for the login again | Sign in with GitHub. This needs the internet |
| The internet stops during the demo | Continue. After steps 3 to 7, comparing and resetting need nothing from GitHub, and the page stays open for up to an hour. Do not stop `npm run demo`. As a backup, have a phone hotspot ready |

## Afterwards

Press Ctrl+C in the terminal of `npm run demo`. To free the memory, run `npm run cluster:stop`.
