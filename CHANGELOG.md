# Changelog

What changed for the person who uses Curio, newest first. The section of a version is its release notes, word for word.

## 0.2.1

- **`curio save` knows a feed you added yourself.** When a site does not say where its feed is, Curio looks for the article in the feeds you follow from that site. Before, it said that no feed was found.
- **`curio save` no longer says that it could not read a page** when the article came in through a feed that gives no text.
- **The Windows installer waits** when Windows still holds the program for a moment. Before, it could stop with an error.

## 0.2.0

- **Save any blog article** with `curio save <address>`. It appears under Saved on all your devices, and Curio follows that blog from then on. Claude can do it for you.
- **A Substack post leads to the whole newsletter**, not only the section it is in.
- **`curio save` adds no second line** for a blog you follow under another address of its feed.
- **A page Curio cannot read is still saved**, from the blog's feed or else as a link. `curio find` also looks for a feed when a site refuses the page.
- **A video keeps playing while you move through Curio.** Away from its own page it floats in the corner, with a link back and a way to close it. Starting an episode closes the video.
- **Articles open in a new tab**, so your page, and what plays on it, stays open.
- **History** lists the episodes and videos you played, the latest first, with what you did not finish on top. Tap an unfinished episode and it goes on where you stopped.
- **A notification when your page is ready**, with the day's headline. Turn it on at the foot of today's page, on each device you want it on. On an iPhone, add Curio to your home screen first and open it from there. A tap opens today, and what plays goes on.
- **A video goes on where you stopped**, on your phone and laptop alike when both open the shared page, like an episode does.

## 0.1.0

The first release. Curio turns the feeds you follow into one page a day.

- **One page a day.** At most 12 picks from your blogs, newsletters, podcasts and YouTube channels. Each has a short summary, takeaways and a link to the original.
- **The day in short.** The page opens with a headline and a few lines on what ties the day together. The picks are grouped by theme, each with one line on why to open it, so you can choose in half a minute.
- **What missed your stack.** At the end of the page you can open the list of what was left out, the nearest misses first, and save one for later.
- **Set up by you or by your agent.** `curio setup` asks what you like and makes the first page. The README has a text to paste into your agent, which then does it with you.
- **You decide what is on it.** Two plain text files hold your feeds and your rules. Tell Claude "no more crypto", and it shows you the line before it writes it. `curio explain` says why something was picked or left out, and "keep the second one" puts a pick in a list of your own.
- **Saved for later.** A bookmark on every pick puts it on the Saved page, under what to read, listen to and watch. Your phone and laptop show the same list when both open the shared page.
- **Listen and watch right here.** An episode or video opens on its own page, with the summary and what was said. An episode keeps playing at the foot of the page while you read on. Stop an episode on your phone and go on from there on your laptop, when both open the shared page.
- **Every morning, by itself**, on a Mac, Linux or Windows. On a Linux machine that is always on, `curio share` shows the page to your own devices over Tailscale.
- **Podcasts and videos** are summarised from their transcript when there is one. Your own machine or a transcription service can listen to the others, up to three hours of sound a day.
- **You hear about trouble.** When a morning fails, the page says when and why, and `curio doctor` says what to do. A backup of your archive is made after every good run.
- **Private.** No account and no tracking. The summaries use your own Claude sign-in, about one call a day. Without Claude you get the feeds' own teasers.

Good to know: the Windows program is not signed, so Smart App Control may refuse it.
