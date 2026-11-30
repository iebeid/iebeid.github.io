/**
 * Dr. Islam Akef Ebeid — Executive Portal Gmail Read-Only Bridge v2 (Google Apps Script)
 * =======================================================================================
 * 1-Time Setup per Gmail Inbox (or Update Existing Deployment):
 *   1. Open https://script.google.com while signed into the Gmail account you want to connect.
 *   2. Paste this entire file into Code.gs and set BRIDGE_SECRET below to your strong passphrase.
 *   3. First time: Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone).
 *      Updating existing bridge: Deploy -> Manage deployments -> pencil (Edit) -> Version: New version -> Deploy.
 *   4. Copy the Web App URL (ends in /exec) and add it inside the "Inbox News Synthesis"
 *      widget in your Executive Portal Dashboard.
 *
 * v2 Upgrades:
 *   - Includes ALL inbox tabs by default (Primary, Updates, Promotions/Newsletters, Social)
 *     so newsletters, digests, CFPs, and announcements are no longer hidden!
 *   - Supports scanning up to 200 inbox threads per request (days=0 scans All Inbox with no date cutoff).
 *   - Extracts clean email bodies (up to 2,200 chars) with safe execution-time guarding.
 *   - Strictly READ-ONLY (never modifies, deletes, or sends emails).
 */

const BRIDGE_SECRET = 'CHANGE_ME_TO_A_STRONG_SECRET_TOKEN';
const BRIDGE_VERSION = 2;

function cleanPlainEmailBody_(raw) {
  var text = String(raw || '')
    .replace(/\r/g, '')
    .replace(/[\u200B-\u200F\uFEFF\u034F\u00AD]/g, '')
    .replace(/https?:\/\/\S{50,}/g, '[link]')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  var cutMarkers = [
    /\nOn\s.+?wrote:\s*\n/i,
    /\n-{3,}\s*Original Message\s*-{3,}/i,
    /\n_{10,}\n/,
    /\nUnsubscribe\b/i,
    /\nTo unsubscribe\b/i,
    /\nManage (?:your )?(?:email )?preferences\b/i,
    /\nYou are receiving this email because\b/i
  ];
  for (var i = 0; i < cutMarkers.length; i++) {
    var m = text.search(cutMarkers[i]);
    if (m > 220) {
      text = text.slice(0, m).trim();
    }
  }

  var lines = text.split('\n');
  var unquoted = lines.filter(function (ln) { return !/^\s*>/.test(ln); });
  if (unquoted.join('\n').trim().length > 100) {
    text = unquoted.join('\n').trim();
  }
  return text;
}

function doGet(e) {
  var startMs = Date.now();
  try {
    var params = (e && e.parameter) || {};
    var token = String(params.token || '').trim();
    var expected = PropertiesService.getScriptProperties().getProperty('BRIDGE_SECRET') || BRIDGE_SECRET;

    if (!expected || expected === 'CHANGE_ME_TO_A_STRONG_SECRET_TOKEN') {
      return jsonOut({
        ok: false,
        bridgeVersion: BRIDGE_VERSION,
        error: 'Set BRIDGE_SECRET in your Google Apps Script before deploying.'
      });
    }
    if (!token || token !== expected) {
      return jsonOut({ ok: false, bridgeVersion: BRIDGE_VERSION, error: 'Unauthorized: invalid bridge token.' });
    }

    // days=0 means "All Inbox" (no date cutoff); otherwise 1..365 days
    var rawDays = parseInt(params.days, 10);
    var days = isNaN(rawDays) ? 30 : Math.max(0, Math.min(365, rawDays));
    var limit = Math.max(1, Math.min(200, parseInt(params.limit || '60', 10) || 60));
    var unreadOnly = String(params.unread || 'false').toLowerCase() === 'true';
    var primaryOnly = String(params.primaryOnly || 'false').toLowerCase() === 'true';

    var threads = [];
    var query = 'in:inbox';
    if (days === 0 && !unreadOnly && !primaryOnly) {
      // Directly fetch the newest threads across ALL inbox tabs with no date cutoff
      threads = GmailApp.getInboxThreads(0, limit);
      query = 'in:inbox (all tabs, no date cutoff)';
    } else {
      var queryParts = ['in:inbox'];
      if (days > 0) queryParts.push('newer_than:' + days + 'd');
      if (unreadOnly) queryParts.push('is:unread');
      if (primaryOnly) queryParts.push('category:primary');
      query = queryParts.join(' ');
      threads = GmailApp.search(query, 0, limit);
    }

    var items = [];
    var unreadCount = 0;
    var truncatedByTime = false;

    for (var i = 0; i < threads.length; i++) {
      // Safety wall-clock guard (24s) so large 150-200 thread scans never time out
      if (i > 0 && (Date.now() - startMs) > 24000) {
        truncatedByTime = true;
        break;
      }
      try {
        var th = threads[i];
        var msgs = th.getMessages();
        if (!msgs || !msgs.length) continue;
        var latest = msgs[msgs.length - 1];
        var isUnread = th.isUnread();
        if (isUnread) unreadCount++;

        var latestClean = cleanPlainEmailBody_(latest.getPlainBody());
        var combinedBody = latestClean;
        if (msgs.length > 1 && latestClean.length < 300) {
          var firstClean = cleanPlainEmailBody_(msgs[0].getPlainBody());
          if (firstClean) {
            combinedBody = '[Thread Start] ' + firstClean.slice(0, 800) + '\n\n[Latest Reply] ' + latestClean.slice(0, 1200);
          }
        }

        var labels = th.getLabels().map(function (lb) { return lb.getName(); });
        var threadId = th.getId();

        items.push({
          id: latest.getId(),
          threadId: threadId,
          subject: th.getFirstMessageSubject() || '(No Subject)',
          from: latest.getFrom() || '',
          to: latest.getTo() || '',
          date: latest.getDate() ? latest.getDate().toISOString() : '',
          isUnread: isUnread,
          isStarred: th.hasStarredMessages(),
          messageCount: msgs.length,
          labels: labels,
          snippet: latestClean.slice(0, 260).replace(/\s+/g, ' ').trim(),
          bodyExcerpt: combinedBody.slice(0, 2200),
          permalink: 'https://mail.google.com/mail/u/0/#inbox/' + threadId
        });
      } catch (threadErr) {
        // Skip individual malformed thread without failing the whole batch
      }
    }

    return jsonOut({
      ok: true,
      bridgeVersion: BRIDGE_VERSION,
      account: Session.getActiveUser().getEmail() || 'Gmail Inbox',
      fetchedAt: new Date().toISOString(),
      query: query,
      days: days,
      limit: limit,
      primaryOnly: primaryOnly,
      truncatedByTime: truncatedByTime,
      totalMatched: threads.length,
      totalReturned: items.length,
      unreadCount: unreadCount,
      emails: items
    });
  } catch (err) {
    return jsonOut({
      ok: false,
      bridgeVersion: BRIDGE_VERSION,
      error: String(err && err.message ? err.message : err)
    });
  }
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
