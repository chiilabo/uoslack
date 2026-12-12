;;; app-slack.el --- Slack Web API connection -*- lexical-binding: t; -*-

;; Author: chiilabo <info@chiilabo.com>
;; URL: https://app.chiilabo.jp/
;; Package-Requires: ((emacs "30.2"))
;; Version: 0.1.1
;; SPDX-License-Identifier: MIT

;;; Commentary:
;; Commands for verifying user OAuth access to Slack.

;;; Code:

(require 'auth-source)
(require 'browse-url)
(require 'cl-lib)
(require 'subr-x)
(require 'json)
(require 'pp)
(require 'rx)
(require 'url)
(require 'url-http)
(require 'url-util)

(defvar url-http-response-status)
(defvar url-http-end-of-headers)

(defgroup app-slack nil
  "Browse and write Slack messages in Emacs."
  :group 'applications)

(defcustom app-slack-confirm-send nil
  "Whether to ask for confirmation before sending a draft to Slack."
  :type 'boolean
  :group 'app-slack)

(defface app-slack-view-heading
  '((t :inherit font-lock-keyword-face :weight bold))
  "Face for the current view's title."
  :group 'app-slack)

(defface app-slack-current-item
  '((t :inherit hl-line :extend t))
  "Face for the selected channel or message heading."
  :group 'app-slack)

(defface app-slack-message-date
  '((t :inherit font-lock-function-name-face :weight bold))
  "Face for dates at the start of message headings."
  :group 'app-slack)

(defface app-slack-message-time
  '((t :inherit font-lock-function-name-face))
  "Face for message times."
  :group 'app-slack)

(defface app-slack-message-author
  '((t :inherit font-lock-function-name-face :weight bold))
  "Face for message authors."
  :group 'app-slack)

(defface app-slack-message-divider
  '((t :inherit font-lock-function-name-face))
  "Face for the equals signs in message headings."
  :group 'app-slack)

(defface app-slack-message-label
  '((t :inherit font-lock-type-face :weight bold))
  "Face for reply counts and the thread parent label."
  :group 'app-slack)

(defface app-slack-compose-context
  '((t :inherit hl-line :extend t))
  "Face for the read-only area of a compose buffer."
  :group 'app-slack)

(defface app-slack-search-match
  '((t :inherit isearch))
  "Face for matching terms in Slack search results."
  :group 'app-slack)

(defun app-slack--token ()
  "Read the user OAuth token from auth-source."
  (let* ((entry (car (auth-source-search :host "slack.com" :user "app-slack"
                                        :require '(:secret) :max 1)))
         (secret (plist-get entry :secret))
         (token (if (functionp secret) (funcall secret) secret)))
    (unless (and (stringp token)
                 (string-match-p
                  (rx string-start (or "xoxp-" "xoxe.xoxp-")
                      (+ (any alnum "._-")) string-end) token))
      (user-error "Store a Slack user OAuth token in auth-source (slack.com, app-slack)"))
    token))

(defun app-slack--response (status)
  "Read the Slack response in the URL buffer, given transport STATUS."
  (goto-char (point-min))
  (cond
   ((eql url-http-response-status 429)
    (let ((delay (mail-fetch-field "Retry-After")))
      (error "%s" (if (and delay (string-match-p (rx string-start (+ digit) string-end) delay))
                      (format "Slack rate limit. Retry in %s seconds" delay)
                    "Slack rate limit. Retry later"))))
   ((and (integerp url-http-response-status)
         (not (<= 200 url-http-response-status 299)))
    (error "Slack returned HTTP %d" url-http-response-status))
   ((or (plist-get status :error) (not url-http-end-of-headers))
    (error "Slack connection failed"))
   (t
    (goto-char url-http-end-of-headers)
    (skip-chars-forward "\r\n")
    (let* ((body (decode-coding-string
                  (buffer-substring-no-properties (point) (point-max)) 'utf-8))
           (response (condition-case nil
                         (json-parse-string body :object-type 'alist :array-type 'list
                                            :false-object nil)
                       (json-parse-error (error "Slack returned invalid JSON")))))
      (unless (and (listp response) (eq (alist-get 'ok response) t))
        (let ((code (and (listp response) (alist-get 'error response))))
          (error "Slack API error: %s"
                 (if (and (stringp code)
                          (string-match-p (rx string-start (+ (any "a-z0-9_")) string-end) code))
                     code "unknown_error"))))
      response))))

(defun app-slack--json-request (parameters)
  "Serialize PARAMETERS as ASCII JSON for the Emacs HTTP request builder."
  ;; Combining UTF-8 bytes with a multibyte header can make url-http
  ;; reject the entire request.  ASCII JSON escapes preserve the text.
  (let ((json (json-serialize parameters)))
    (encode-coding-string
     (replace-regexp-in-string
      "[^[:ascii:]]"
      (lambda (match)
        (let ((codepoint (aref match 0)))
          (if (< codepoint #x10000)
              (format "\\u%04x" codepoint)
            (let ((offset (- codepoint #x10000)))
              (format "\\u%04x\\u%04x" (+ #xd800 (ash offset -10))
                      (+ #xdc00 (logand offset #x3ff)))))))
      (if (multibyte-string-p json) json (decode-coding-string json 'utf-8))
      t t)
     'us-ascii)))

(defun app-slack--request (method parameters callback &optional post)
  "Call METHOD with PARAMETERS, then call CALLBACK with result and error.
When POST is non-nil, send a JSON POST."
  (let* ((url-request-method (if post "POST" "GET"))
         (url-request-extra-headers
          (cons (cons "Authorization" (concat "Bearer " (app-slack--token)))
                (when post '(("Content-Type" . "application/json; charset=utf-8")))))
         (url-request-data
          (when post (if parameters
                         (app-slack--json-request parameters)
                       "{}")))
         (url-debug nil)
         (url-max-redirections 0)
         (endpoint (concat "https://slack.com/api/" method
                           (when (and parameters (not post))
                             (concat "?" (url-build-query-string parameters))))))
    (let ((buffer
           (url-retrieve
            endpoint
            (lambda (status)
              (let (result failure)
                (unwind-protect
                    (condition-case err
                        (setq result (app-slack--response status))
                      (error (setq failure (error-message-string err))))
                  (kill-buffer (current-buffer)))
                (funcall callback result failure)))
            nil t t)))
      (when (buffer-live-p buffer)
        (with-current-buffer buffer
          (setq-local url-debug nil
                      url-max-redirections 0))))))

(defun app-slack--show (result failure)
  "Display RESULT locally, or report FAILURE in the echo area."
  (if failure
      (message "%s" failure)
    (with-current-buffer (get-buffer-create "*app-slack connection check*")
      (let ((inhibit-read-only t))
        (erase-buffer)
        (pp result (current-buffer))
        (goto-char (point-min)))
      (special-mode)
      (display-buffer (current-buffer)))))

(defun app-slack--read-page (method parameters cursor)
  "Display one page from METHOD using PARAMETERS and CURSOR."
  (app-slack--request method
                      (if (or (null cursor) (equal cursor "")) parameters
                        (append parameters (list (list "cursor" cursor))))
                      #'app-slack--show))

(defun app-slack-check-auth ()
  "Show the workspace and authenticated Slack user."
  (interactive)
  (app-slack--request "auth.test" nil #'app-slack--show t))

(defun app-slack-check-channels (&optional cursor)
  "Show a page of joined channels, starting at CURSOR."
  (interactive (list (read-string "Next cursor (empty for first page): ")))
  (app-slack--read-page "users.conversations"
                        '(("types" "public_channel,private_channel")
                          ("exclude_archived" "true") ("limit" "100"))
                        cursor))

(defun app-slack-check-history (channel &optional cursor)
  "Show a page of CHANNEL history, starting at CURSOR."
  (interactive (list (read-string "Channel ID: ")
                     (read-string "Next cursor (empty for first page): ")))
  (app-slack--read-page "conversations.history"
                        (list (list "channel" channel) '("limit" "15"))
                        cursor))

(defun app-slack-check-thread (channel parent &optional cursor)
  "Show a page of replies to PARENT in CHANNEL, starting at CURSOR."
  (interactive (list (read-string "Channel ID: ") (read-string "Parent ts: ")
                     (read-string "Next cursor (empty for first page): ")))
  (app-slack--read-page "conversations.replies"
                        (list (list "channel" channel) (list "ts" parent) '("limit" "15"))
                        cursor))

(defun app-slack-check-write (channel)
  "Create and edit one test message in CHANNEL after confirmation."
  (interactive (list (read-string "Test channel ID: ")))
  (when (yes-or-no-p (format "Create and edit one test message in %s? " channel))
    (app-slack--request
     "chat.postMessage" (list (cons 'channel channel) '(text . "app-slack 接続テスト 🧪"))
     (lambda (posted failure)
       (let ((timestamp (alist-get 'ts posted)))
         (cond
          (failure (message "Test post failed: %s. Check Slack before retrying" failure))
          ((not (and (equal (alist-get 'channel posted) channel) (stringp timestamp)))
           (message "Test post returned no matching message ID. Check Slack before retrying"))
          (t
           (app-slack--request
            "chat.update" (list (cons 'channel channel) (cons 'ts timestamp)
                                '(text . "app-slack 接続テスト 🧪（編集済み）"))
            (lambda (edited edit-failure)
              (if edit-failure
                  (message "Test post created at %s. Edit failed: %s" timestamp edit-failure)
                (app-slack--show edited nil)))
            t)))))
     t)))

(cl-defstruct app-slack--view
  kind title channel timestamp date term rows cursor selection loading loaded)

(defvar-local app-slack--views nil
  "Stack of views for the current Slack buffer.")

(defvar-local app-slack--remember-position nil)

(defvar-local app-slack--selection-overlay nil)

(defvar-local app-slack--heading-width nil)

(defvar-keymap app-slack-browser-mode-map
  :parent special-mode-map
  "RET" #'app-slack-open-item
  "n" #'app-slack-next-item
  "p" #'app-slack-previous-item
  "g" #'app-slack-refresh
  "q" #'app-slack-back
  "o" #'app-slack-more
  "d" #'app-slack-history-date
  "c" #'app-slack-compose-post
  "r" #'app-slack-compose-reply
  "e" #'app-slack-compose-edit)

(keymap-set app-slack-browser-mode-map "s" #'app-slack-search)

(define-derived-mode app-slack-browser-mode special-mode "Slack"
  "Browse Slack channels, messages, and threads."
  (add-hook 'post-command-hook #'app-slack--highlight-item nil t))

(defun app-slack--row ()
  "Return the item displayed at point."
  (get-text-property (point) 'app-slack-row))

(defun app-slack--row-id (row)
  "Return the channel or message identifier of ROW."
  (or (alist-get 'id row) (alist-get 'ts row)))

(defun app-slack--highlight-item ()
  "Highlight the heading of the item at point."
  (if-let* ((row (app-slack--row)))
      (let* ((start (if (and (> (point) (point-min))
                             (eq row (get-text-property (1- (point)) 'app-slack-row)))
                        (or (previous-single-property-change (point) 'app-slack-row)
                            (point-min))
                      (point)))
             (end (save-excursion
                    (goto-char start)
                    (min (point-max) (1+ (line-end-position))))))
        (unless (overlayp app-slack--selection-overlay)
          (setq app-slack--selection-overlay (make-overlay start end))
          (overlay-put app-slack--selection-overlay 'face 'app-slack-current-item))
        (move-overlay app-slack--selection-overlay start end))
    (when (overlayp app-slack--selection-overlay)
      (delete-overlay app-slack--selection-overlay))))

(defun app-slack--move (direction)
  "Move to the next item in DIRECTION."
  (let ((position (point))
        (current (app-slack--row))
        row)
    (while (and (not row)
                (setq position
                      (if (< direction 0)
                          (previous-single-property-change position 'app-slack-row)
                        (next-single-property-change position 'app-slack-row))))
      (let ((candidate (get-text-property position 'app-slack-row)))
        (unless (eq candidate current) (setq row candidate))))
    (when row
      (goto-char position)
      (app-slack--highlight-item))))

(defun app-slack-next-item ()
  "Move to the next channel or message."
  (interactive)
  (app-slack--move 1))

(defun app-slack-previous-item ()
  "Move to the previous channel or message."
  (interactive)
  (app-slack--move -1))

(defun app-slack--message-heading (row parent)
  "Format a heading for ROW, adding a label when PARENT is non-nil."
  (let* ((timestamp (alist-get 'ts row))
         (time (when timestamp (seconds-to-time (string-to-number timestamp))))
         (count (alist-get 'reply_count row)))
    (concat (when time
              (concat (propertize (format-time-string "%Y-%m-%d" time)
                                  'face 'app-slack-message-date)
                      " "
                      (propertize (format-time-string "%H:%M" time)
                                  'face 'app-slack-message-time)))
            "  " (propertize (or (alist-get 'user row) (alist-get 'username row) "")
                            'face 'app-slack-message-author)
            (when parent (propertize "  親投稿" 'face 'app-slack-message-label))
            (when (and (integerp count) (> count 0))
              (propertize (format "  [%d replies]" count) 'face 'app-slack-message-label)))))

(defun app-slack--window-text-width (window)
  "Return the usable text width of WINDOW in pixels."
  (with-selected-window window
    (pcase-let ((`(,left ,right . ,_) (window-fringes window)))
      (- (window-body-width window t)
         (line-number-display-width t)
         (if (and (display-graphic-p) overflow-newline-into-fringe
                  (> left 0) (> right 0))
             0
           (window-font-width window))))))

(defun app-slack--insert-heading (row parent window)
  "Insert ROW's heading and fill the remaining width of WINDOW with equals signs."
  (let ((start (point)))
    (insert "## " (app-slack--message-heading row parent))
    (let ((end (point)))
      (insert " ")
      (let ((count
             (if window
                 (let ((width (car (window-text-pixel-size window start (point) t))))
                   (insert (propertize "=" 'face 'app-slack-message-divider))
                   (let* ((with-equals (car (window-text-pixel-size window start (point) t)))
                          (equals-width (- with-equals width)))
                     (delete-char -1)
                     (if (> equals-width 0)
                         (/ (- app-slack--heading-width width) equals-width)
                       0)))
               (- app-slack--heading-width
                  (string-width (buffer-substring-no-properties start (point)))))))
        (if (> count 0)
            (insert (propertize (make-string count ?=) 'face 'app-slack-message-divider))
          (delete-region end (point)))))))

(defun app-slack--resize-headings (window)
  "Redraw Slack headings when the width of WINDOW changes."
  (with-current-buffer (window-buffer window)
    (when-let* ((view (car app-slack--views))
                ((not (eq (app-slack--view-kind view) 'channels)))
                ((eq window (get-buffer-window (current-buffer) t)))
                (width (app-slack--window-text-width window))
                ((not (eql width app-slack--heading-width))))
      (setf (app-slack--view-selection view) (app-slack--row-id (app-slack--row)))
      (app-slack--render view))))

(defun app-slack--insert-search-result (text)
  "Insert TEXT with Slack's search markers converted to a face."
  (let ((start 0)
        matched)
    (while (string-match (rx (any #xe000 #xe001)) text start)
      (let ((part (substring text start (match-beginning 0))))
        (insert (if matched (propertize part 'face 'app-slack-search-match) part)))
      (setq matched (= (aref text (match-beginning 0)) #xe000)
            start (match-end 0)))
    (insert (substring text start))))

(defun app-slack--render (view)
  "Display VIEW and restore its selected item."
  (add-hook 'window-size-change-functions #'app-slack--resize-headings nil t)
  (let ((window (get-buffer-window (current-buffer) t))
        (inhibit-read-only t)
        first selected)
    ;; The window-size hook recalculates after a hidden buffer is displayed.
    (setq app-slack--heading-width
          (if window (app-slack--window-text-width window) (window-max-chars-per-line)))
    (erase-buffer)
    (insert (propertize (app-slack--view-title view) 'face 'app-slack-view-heading) "\n\n")
    (dolist (row (app-slack--view-rows view))
      (let ((start (point))
            (id (app-slack--row-id row))
            (parent (and (eq (app-slack--view-kind view) 'thread)
                         (equal (alist-get 'ts row) (app-slack--view-timestamp view)))))
        (unless first (setq first start))
        (when (and id (equal id (app-slack--view-selection view)))
          (setq selected start))
        (if (eq (app-slack--view-kind view) 'channels)
            (insert "#" (alist-get 'name row) "\n")
          (app-slack--insert-heading row parent window)
          (insert "\n")
          (let ((text (or (alist-get 'text row) "")))
            (if (eq (app-slack--view-kind view) 'search)
                (app-slack--insert-search-result text)
              (insert text)))
          (insert "\n"))
        (put-text-property start (point) 'app-slack-row row)
        (when parent (insert (propertize "────────────────\n" 'face 'shadow)))
        (unless (eq (app-slack--view-kind view) 'channels) (insert "\n"))))
    (unless first
      (insert (if (app-slack--view-loading view)
                  "Loading…\n"
                "No items. Press g to refresh.\n")))
    (goto-char (or selected first (point-min)))
    (app-slack--highlight-item)))

(defun app-slack--date-range (date)
  "Return the bounds for DATE in Emacs's local time zone."
  (unless (string-match-p (rx string-start (= 4 digit) "-" (= 2 digit)
                             "-" (= 2 digit) string-end) date)
    (user-error "Enter a date as YYYY-MM-DD"))
  (pcase-let* ((`(,year ,month ,day) (mapcar #'string-to-number (split-string date "-")))
               (start (encode-time 0 0 0 day month year))
               (end (encode-time 0 0 0 (1+ day) month year)))
    (unless (equal date (format-time-string "%Y-%m-%d" start))
      (user-error "Enter a valid calendar date"))
    (list (list "oldest" (format-time-string "%s" start))
          (list "latest" (format "%d.999999" (1- (time-convert end 'integer))))
          '("inclusive" "true"))))

(defun app-slack--channel-title (view)
  "Return the channel portion of VIEW's title."
  (car (split-string (app-slack--view-title view) " / " t)))

(defun app-slack--view-query (view)
  "Return the Slack API method and parameters for VIEW."
  (let ((channel (app-slack--view-channel view)))
    (pcase (app-slack--view-kind view)
      ('channels
       '("users.conversations" ("types" "public_channel,private_channel")
         ("exclude_archived" "true") ("limit" "100")))
      ('history
       (append (list "conversations.history" (list "channel" channel) '("limit" "15"))
               (when-let* ((date (app-slack--view-date view)))
                 (app-slack--date-range date))))
      ('thread
       (list "conversations.replies" (list "channel" channel)
             (list "ts" (app-slack--view-timestamp view)) '("limit" "15")))
      ('search
       (list "search.messages"
             (list "query" (format "in:%s %s"
                                   (string-remove-prefix "#" (app-slack--channel-title view))
                                   (app-slack--view-term view)))
             '("count" "20") '("highlight" "true"))))))

(defun app-slack--view-page (view response)
  "Return (ROWS . NEXT) for VIEW from a Slack RESPONSE."
  (pcase (app-slack--view-kind view)
    ('search
     (let* ((messages (alist-get 'messages response))
            (paging (alist-get 'paging messages))
            (page (alist-get 'page paging))
            (pages (alist-get 'pages paging)))
       (cons (cl-remove-if-not
              (lambda (match)
                (equal (app-slack--view-channel view)
                       (alist-get 'id (alist-get 'channel match))))
              (alist-get 'matches messages))
             (when (and (integerp page) (integerp pages) (< page (min pages 100)))
               (number-to-string (1+ page))))))
    (_
     (let ((next (alist-get 'next_cursor (alist-get 'response_metadata response))))
       (cons (alist-get (if (eq (app-slack--view-kind view) 'channels)
                            'channels 'messages)
                        response)
             (and (stringp next) (not (string-empty-p next)) next))))))

(defun app-slack--load-view (view &optional more after)
  "Fetch VIEW asynchronously, appending its next page when MORE is set.
If supplied, call AFTER with the failure string or nil, in the active view."
  (when (app-slack--view-loading view)
    (user-error "Slack is already loading this view"))
  (pcase-let* ((`(,method . ,parameters) (app-slack--view-query view))
               (buffer (current-buffer))
               (cursor (and more (app-slack--view-cursor view))))
    (setf (app-slack--view-loading view) t)
    (when (and (eq view (car app-slack--views))
               (not (app-slack--view-rows view)))
      (app-slack--render view))
    (condition-case err
        (app-slack--request
         method (if cursor
                    (append parameters
                            (list (list (if (eq (app-slack--view-kind view) 'search)
                                           "page" "cursor")
                                        cursor)))
                  parameters)
         (lambda (response failure)
           (setf (app-slack--view-loading view) nil)
           (when (buffer-live-p buffer)
             (with-current-buffer buffer
               (when (memq view app-slack--views)
                 (let ((active (eq view (car app-slack--views))))
                   (if failure
                       (when active
                         (unless (app-slack--view-rows view) (app-slack--render view))
                         (message "%s" failure))
                     (let ((page (app-slack--view-page view response)))
                       (when-let* ((selection (and active (app-slack--row-id (app-slack--row)))))
                         (setf (app-slack--view-selection view) selection))
                       (setf (app-slack--view-rows view)
                             (append (when more (app-slack--view-rows view)) (car page))
                             (app-slack--view-cursor view) (cdr page)
                             (app-slack--view-loaded view) t)
                       (when active
                         (app-slack--render view)
                         (unless after (app-slack--save-position view)))))
                   (when (and active after) (funcall after failure))))))))
      (error
       (setf (app-slack--view-loading view) nil)
       (unless (app-slack--view-rows view) (app-slack--render view))
       (signal (car err) (cdr err))))))

(defun app-slack--open-view (view &optional after)
  "Open VIEW in the current Slack buffer, calling AFTER on completion."
  (when-let* ((previous (car app-slack--views)))
    (setf (app-slack--view-selection previous) (app-slack--row-id (app-slack--row))))
  (push view app-slack--views)
  (app-slack--load-view view nil after))

(defun app-slack--position-file ()
  "Return the local file used to remember the last Slack location."
  (expand-file-name "app-slack-position.json" user-emacs-directory))

(defun app-slack--save-position (view)
  "Remember the channel and optional parent timestamp of a loaded VIEW."
  (when (and app-slack--remember-position (app-slack--view-loaded view)
             (memq (app-slack--view-kind view) '(history thread)))
    (condition-case nil
        (let* ((file (app-slack--position-file))
               (directory (file-name-directory file))
               (position (list (cons 'channel (app-slack--view-channel view))))
               temp)
          (when-let* ((timestamp (app-slack--view-timestamp view)))
            (push (cons 'thread timestamp) position))
          (make-directory directory t)
          (unwind-protect
              (progn
                (setq temp (make-temp-file (expand-file-name ".app-slack-" directory)))
                (with-temp-file temp (insert (json-serialize position)))
                (rename-file temp file t)
                (setq temp nil))
            (when temp (delete-file temp))))
      (file-error (message "Could not save the Slack viewing position")))))

(defun app-slack--read-position ()
  "Read the saved Slack position, if available."
  (condition-case nil
      (with-temp-buffer
        (insert-file-contents (app-slack--position-file))
        (let ((position (json-parse-buffer :object-type 'alist)))
          (when (listp position) position)))
    (error nil)))

(defun app-slack--restore-history (root channel name timestamp)
  "Restore CHANNEL and optional TIMESTAMP above ROOT using NAME."
  (let ((history (make-app-slack--view :kind 'history :title (concat "#" name)
                                       :channel channel :selection timestamp)))
    (app-slack--open-view
     history
     (lambda (failure)
       (cond
        (failure
         (pop app-slack--views)
         (app-slack--render root))
        ((stringp timestamp)
         (app-slack--open-thread
          history timestamp nil
          (lambda (thread-failure)
            (when thread-failure
              (pop app-slack--views)
              (app-slack--render history))))))))
    (setf (app-slack--view-selection root) channel)))

(defun app-slack--restore-position (root)
  "Restore the previously visited channel and thread above ROOT."
  (let* ((position (app-slack--read-position))
         (channel (alist-get 'channel position))
         (timestamp (alist-get 'thread position))
         (buffer (current-buffer)))
    (when (and (stringp channel) (not (string-empty-p channel)))
      (app-slack--request
       "conversations.info" (list (list "channel" channel))
       (lambda (response failure)
         (when (buffer-live-p buffer)
           (with-current-buffer buffer
             (when (eq root (car app-slack--views))
               (let ((name (alist-get 'name (alist-get 'channel response))))
                 (cond
                  (failure (message "Could not restore Slack channel: %s" failure))
                  ((stringp name)
                   (app-slack--restore-history root channel name timestamp))))))))))))

;;;###autoload
(defun app-slack ()
  "Browse the Slack channels associated with your user OAuth token."
  (interactive)
  (switch-to-buffer (get-buffer-create "*Slack*"))
  (unless (derived-mode-p 'app-slack-browser-mode)
    (app-slack-browser-mode))
  (setq app-slack--remember-position t)
  (unless app-slack--views
    (let ((root (make-app-slack--view :kind 'channels :title "Slack channels")))
      (app-slack--open-view root)
      (app-slack--restore-position root))))

(defun app-slack--open-thread (view timestamp &optional selection after)
  "Open the thread at TIMESTAMP in VIEW, selecting SELECTION if present."
  (app-slack--open-view
   (make-app-slack--view :kind 'thread :channel (app-slack--view-channel view)
                         :timestamp timestamp :selection selection
                         :title (concat (app-slack--channel-title view) " / Thread"))
   after))

(defun app-slack-search (term)
  "Search for TERM in the current Slack channel, including replies."
  (interactive (list (read-string "Search this Slack channel: ")))
  (let ((view (car app-slack--views)))
    (unless (app-slack--view-channel view) (user-error "Open a channel first"))
    (when (string-blank-p term) (user-error "Enter search terms"))
    (app-slack--open-view
     (make-app-slack--view :kind 'search :channel (app-slack--view-channel view)
                           :term (string-trim term)
                           :title (concat (app-slack--channel-title view) " / Search: " term)))))

(defun app-slack--open-search-match (view row)
  "Open ROW from search VIEW in its thread or in Slack."
  (let* ((permalink (alist-get 'permalink row))
         (url (and (stringp permalink) (url-generic-parse-url permalink)))
         (query (and url (cdr (url-path-and-query url))))
         (parent (or (alist-get 'thread_ts row)
                     (cadr (assoc "thread_ts" (and query (url-parse-query-string query)))))))
    (cond
     ((and (stringp parent) (not (string-empty-p parent)))
      (app-slack--open-thread view parent (alist-get 'ts row)))
     ((and url (equal (url-type url) "https")
           (string-suffix-p ".slack.com" (or (url-host url) "")))
      (browse-url permalink))
     (t (user-error "Slack did not return a link to this search result")))))

(defun app-slack-open-item ()
  "Open the channel or thread at point."
  (interactive)
  (let ((view (car app-slack--views))
        (row (app-slack--row)))
    (unless row (user-error "Move to a channel or message first"))
    (pcase (app-slack--view-kind view)
      ('channels
       (app-slack--open-view
        (make-app-slack--view :kind 'history :channel (alist-get 'id row)
                              :title (concat "#" (alist-get 'name row)))))
      ('history
       (app-slack--open-thread view (or (alist-get 'thread_ts row) (alist-get 'ts row))))
      ('search (app-slack--open-search-match view row))
      ('thread (user-error "This message is already in a thread")))))

(defun app-slack-history-date (date)
  "Open the current channel's history for DATE in local time."
  (interactive (list (read-string "Date (YYYY-MM-DD): " (format-time-string "%Y-%m-%d"))))
  (let ((view (car app-slack--views)))
    (unless (eq (app-slack--view-kind view) 'history)
      (user-error "Open a channel first"))
    (app-slack--date-range date)
    (app-slack--open-view
     (make-app-slack--view :kind 'history :channel (app-slack--view-channel view)
                           :date date :title (concat (app-slack--channel-title view) " / " date)))))

(defun app-slack-refresh ()
  "Reload the first page of the current Slack view."
  (interactive)
  (app-slack--load-view (car app-slack--views)))

(defun app-slack-more ()
  "Append the next page to the current Slack view."
  (interactive)
  (let ((view (car app-slack--views)))
    (unless (app-slack--view-cursor view) (user-error "No more items"))
    (app-slack--load-view view t)))

(defun app-slack-back ()
  "Return to the preceding Slack view or close the window's Slack buffer."
  (interactive)
  (if (cdr app-slack--views)
      (progn
        (pop app-slack--views)
        (app-slack--render (car app-slack--views))
        (when-let* ((location (cl-find-if (lambda (view)
                                           (memq (app-slack--view-kind view) '(history thread)))
                                         app-slack--views)))
          (app-slack--save-position location)))
    (setq app-slack--views nil)
    (quit-window)))

(cl-defstruct app-slack--draft
  operation source view channel-name timestamp body-start sending)

(defvar-local app-slack--draft nil)

(defvar-keymap app-slack-compose-mode-map)

(keymap-set app-slack-compose-mode-map "C-x C-s" #'app-slack-send)
(keymap-set app-slack-compose-mode-map "C-x C-k" #'app-slack-discard)

(define-derived-mode app-slack-compose-mode text-mode "Slack Compose"
  "Compose a Slack post, reply, or edit."
  (setq-local buffer-offer-save nil))

(defun app-slack--thread-parent (view)
  "Return the loaded parent message of thread VIEW."
  (cl-find (app-slack--view-timestamp view) (app-slack--view-rows view)
           :key #'app-slack--row-id :test #'equal))

(defun app-slack--compose (operation view &optional parent original)
  "Open a draft for OPERATION in VIEW, showing PARENT and ORIGINAL when given."
  (let ((source (current-buffer))
        (channel-name (app-slack--channel-title view)))
    (switch-to-buffer (generate-new-buffer "*Slack compose*"))
    (app-slack-compose-mode)
    (insert (format "%s in %s\n" (capitalize (symbol-name operation)) channel-name))
    (when parent
      (insert "\nThread parent:\n" (or (alist-get 'text parent) "") "\n"))
    (when original
      (insert "\nOriginal message:\n" (or (alist-get 'text original) "") "\n"))
    (insert "\nMessage:\n")
    (add-text-properties (point-min) (point)
                         '(read-only t face app-slack-compose-context
                           rear-nonsticky (read-only face)))
    (setq app-slack--draft
          (make-app-slack--draft :operation operation :source source :view view
                                 :channel-name channel-name :body-start (point)
                                 :timestamp (alist-get 'ts (or original parent))))
    (when original
      (insert (or (alist-get 'text original) ""))
      (goto-char (app-slack--draft-body-start app-slack--draft)))
    (setq buffer-undo-list nil)))

(defun app-slack-compose-post ()
  "Compose a new top-level message in the current channel."
  (interactive)
  (let ((view (car app-slack--views)))
    (unless (app-slack--view-channel view) (user-error "Open a channel first"))
    (app-slack--compose 'post view)))

(defun app-slack-compose-reply ()
  "Compose a reply to the current thread or selected parent message."
  (interactive)
  (let* ((view (car app-slack--views))
         (parent (pcase (app-slack--view-kind view)
                   ('thread (app-slack--thread-parent view))
                   ('history (app-slack--row))))
         (timestamp (alist-get 'ts parent))
         (thread (alist-get 'thread_ts parent)))
    (unless timestamp (user-error "Select a message or wait for the thread to load"))
    (when (and thread (not (equal thread timestamp)))
      (user-error "Open the thread first to see its parent"))
    (app-slack--compose 'reply view parent)))

(defun app-slack-compose-edit ()
  "Verify ownership and compose an edit to the selected message."
  (interactive)
  (let* ((view (car app-slack--views))
         (row (app-slack--row))
         (timestamp (alist-get 'ts row))
         (author (alist-get 'user row))
         (parent (when (eq (app-slack--view-kind view) 'thread)
                   (app-slack--thread-parent view)))
         (source (current-buffer))
         (window (selected-window)))
    (unless (and (memq (app-slack--view-kind view) '(history thread)) timestamp author)
      (user-error "Select a message in the channel history or thread to edit"))
    (app-slack--request
     "auth.test" nil
     (lambda (identity failure)
       (cond
        (failure (message "%s" failure))
        ((not (equal author (alist-get 'user_id identity)))
         (message "Only messages from your Slack user can be edited"))
        ((and (eq window (selected-window)) (eq source (window-buffer window)))
         (with-current-buffer source
           (when (and (eq view (car app-slack--views))
                      (equal timestamp (app-slack--row-id (app-slack--row))))
             (app-slack--compose 'edit view (unless (eq parent row) parent) row))))))
     t)))

(defun app-slack--finish-send (draft buffer failure)
  "Complete sending DRAFT from BUFFER or report FAILURE."
  (setf (app-slack--draft-sending draft) nil)
  (if failure
      (progn
        (when (buffer-live-p buffer)
          (with-current-buffer buffer (setq buffer-read-only nil)))
        (message "Slack send failed: %s. Check Slack before retrying" failure))
    (let ((source (app-slack--draft-source draft))
          (view (app-slack--draft-view draft)))
      (when (and (eq buffer (window-buffer)) (buffer-live-p source))
        (switch-to-buffer source))
      (when (buffer-live-p buffer) (kill-buffer buffer))
      (message "Slack message saved")
      (when (buffer-live-p source)
        (with-current-buffer source
          (when (and (memq view app-slack--views) (not (app-slack--view-loading view)))
            (condition-case nil
                (app-slack--load-view view)
              (error (message "Slack message saved. Press g to refresh")))))))))

(defun app-slack-send ()
  "Send the current draft to its original destination.
Ask first when `app-slack-confirm-send' is enabled."
  (interactive)
  (let* ((draft app-slack--draft)
         (operation (app-slack--draft-operation draft))
         (timestamp (app-slack--draft-timestamp draft))
         (body (buffer-substring-no-properties (app-slack--draft-body-start draft) (point-max)))
         (channel (app-slack--view-channel (app-slack--draft-view draft)))
         (method (if (eq operation 'edit) "chat.update" "chat.postMessage"))
         (parameters (append (list (cons 'channel channel) (cons 'text body))
                             (pcase operation
                               ('edit (list (cons 'ts timestamp)))
                               ('reply (list (cons 'thread_ts timestamp))))))
         (buffer (current-buffer)))
    (when (app-slack--draft-sending draft) (user-error "Slack is already sending this draft"))
    (when (string-blank-p body) (user-error "Enter a message first"))
    (when (or (not app-slack-confirm-send)
              (yes-or-no-p (format "%s in %s%s? "
                                   (capitalize (symbol-name operation))
                                   (app-slack--draft-channel-name draft)
                                   (if timestamp (format " (%s)" timestamp) ""))))
      (setf (app-slack--draft-sending draft) t)
      (setq buffer-read-only t)
      (condition-case err
          (app-slack--request method parameters
                              (lambda (_response failure)
                                (app-slack--finish-send draft buffer failure))
                              t)
        (error
         (setf (app-slack--draft-sending draft) nil)
         (setq buffer-read-only nil)
         (signal (car err) (cdr err)))))))

(defun app-slack-discard ()
  "Discard the current unsent draft after confirmation."
  (interactive)
  (when (app-slack--draft-sending app-slack--draft)
    (user-error "Slack is already sending this draft"))
  (when (yes-or-no-p "Discard this Slack draft? ")
    (let ((buffer (current-buffer))
          (source (app-slack--draft-source app-slack--draft)))
      (when (buffer-live-p source) (switch-to-buffer source))
      (kill-buffer buffer))))

(provide 'app-slack)
;;; app-slack.el ends here
