;;; uoslack.el --- Minimal Slack client for Emacs -*- lexical-binding: t; -*-

;; Author: chiilabo <info@chiilabo.com>
;; URL: https://app.chiilabo.jp/
;; Package-Requires: ((emacs "30.2"))
;; Version: 0.1.1
;; SPDX-License-Identifier: MIT

;;; Commentary:
;; Commands for verifying user OAuth access to Slack.
;;
;; uoslack was inspired by emacs-slack
;; (https://github.com/emacs-slack/emacs-slack).
;; Many thanks to its developers and contributors.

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

(defgroup uoslack nil
  "Browse and write Slack messages in Emacs."
  :group 'applications)

(defcustom uoslack-confirm-send nil
  "Whether to ask for confirmation before sending a draft to Slack."
  :type 'boolean
  :group 'uoslack)

(defface uoslack-view-heading
  '((t :inherit font-lock-keyword-face :weight bold))
  "Face for the current view's title."
  :group 'uoslack)

(defface uoslack-current-item
  '((t :inherit hl-line :extend t))
  "Face for the selected channel or message heading."
  :group 'uoslack)

(defface uoslack-message-date
  '((t :inherit font-lock-function-name-face :weight bold))
  "Face for dates at the start of message headings."
  :group 'uoslack)

(defface uoslack-message-time
  '((t :inherit font-lock-function-name-face))
  "Face for message times."
  :group 'uoslack)

(defface uoslack-message-author
  '((t :inherit font-lock-function-name-face :weight bold))
  "Face for message authors."
  :group 'uoslack)

(defface uoslack-message-divider
  '((t :inherit font-lock-function-name-face))
  "Face for the equals signs in message headings."
  :group 'uoslack)

(defface uoslack-message-label
  '((t :inherit font-lock-type-face :weight bold))
  "Face for reply counts and the thread parent label."
  :group 'uoslack)

(defface uoslack-compose-context
  '((t :inherit hl-line :extend t))
  "Face for the read-only area of a compose buffer."
  :group 'uoslack)

(defface uoslack-search-match
  '((t :inherit isearch))
  "Face for matching terms in Slack search results."
  :group 'uoslack)

(defun uoslack--token ()
  "Read the user OAuth token from auth-source."
  (let* ((entry (car (or (auth-source-search :host "slack.com" :user "uoslack"
                                             :require '(:secret) :max 1)
                         (auth-source-search :host "slack.com" :user "app-slack"
                                             :require '(:secret) :max 1))))
         (secret (plist-get entry :secret))
         (token (if (functionp secret) (funcall secret) secret)))
    (unless (and (stringp token)
                 (string-match-p
                  (rx string-start (or "xoxp-" "xoxe.xoxp-")
                      (+ (any alnum "._-")) string-end) token))
      (user-error "Store a Slack user OAuth token in auth-source (slack.com, uoslack)"))
    token))

(defun uoslack--response (status)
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

(defun uoslack--json-request (parameters)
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

(defun uoslack--request (method parameters callback &optional post)
  "Call METHOD with PARAMETERS, then call CALLBACK with result and error.
When POST is non-nil, send a JSON POST."
  (let* ((url-request-method (if post "POST" "GET"))
         (url-request-extra-headers
          (cons (cons "Authorization" (concat "Bearer " (uoslack--token)))
                (when post '(("Content-Type" . "application/json; charset=utf-8")))))
         (url-request-data
          (when post (if parameters
                         (uoslack--json-request parameters)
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
                        (setq result (uoslack--response status))
                      (error (setq failure (error-message-string err))))
                  (kill-buffer (current-buffer)))
                (funcall callback result failure)))
            nil t t)))
      (when (buffer-live-p buffer)
        (with-current-buffer buffer
          (setq-local url-debug nil
                      url-max-redirections 0))))))

(defun uoslack--show (result failure)
  "Display RESULT locally, or report FAILURE in the echo area."
  (if failure
      (message "%s" failure)
    (with-current-buffer (get-buffer-create "*uoslack connection check*")
      (let ((inhibit-read-only t))
        (erase-buffer)
        (pp result (current-buffer))
        (goto-char (point-min)))
      (special-mode)
      (display-buffer (current-buffer)))))

(defun uoslack--read-page (method parameters cursor)
  "Display one page from METHOD using PARAMETERS and CURSOR."
  (uoslack--request method
                      (if (or (null cursor) (equal cursor "")) parameters
                        (append parameters (list (list "cursor" cursor))))
                      #'uoslack--show))

(defun uoslack-check-auth ()
  "Show the workspace and authenticated Slack user."
  (interactive)
  (uoslack--request "auth.test" nil #'uoslack--show t))

(defun uoslack-check-channels (&optional cursor)
  "Show a page of joined channels, starting at CURSOR."
  (interactive (list (read-string "Next cursor (empty for first page): ")))
  (uoslack--read-page "users.conversations"
                        '(("types" "public_channel,private_channel")
                          ("exclude_archived" "true") ("limit" "100"))
                        cursor))

(defun uoslack-check-history (channel &optional cursor)
  "Show a page of CHANNEL history, starting at CURSOR."
  (interactive (list (read-string "Channel ID: ")
                     (read-string "Next cursor (empty for first page): ")))
  (uoslack--read-page "conversations.history"
                        (list (list "channel" channel) '("limit" "15"))
                        cursor))

(defun uoslack-check-thread (channel parent &optional cursor)
  "Show a page of replies to PARENT in CHANNEL, starting at CURSOR."
  (interactive (list (read-string "Channel ID: ") (read-string "Parent ts: ")
                     (read-string "Next cursor (empty for first page): ")))
  (uoslack--read-page "conversations.replies"
                        (list (list "channel" channel) (list "ts" parent) '("limit" "15"))
                        cursor))

(defun uoslack-check-write (channel)
  "Create and edit one test message in CHANNEL after confirmation."
  (interactive (list (read-string "Test channel ID: ")))
  (when (yes-or-no-p (format "Create and edit one test message in %s? " channel))
    (uoslack--request
     "chat.postMessage" (list (cons 'channel channel) '(text . "uoslack 接続テスト 🧪"))
     (lambda (posted failure)
       (let ((timestamp (alist-get 'ts posted)))
         (cond
          (failure (message "Test post failed: %s. Check Slack before retrying" failure))
          ((not (and (equal (alist-get 'channel posted) channel) (stringp timestamp)))
           (message "Test post returned no matching message ID. Check Slack before retrying"))
          (t
           (uoslack--request
            "chat.update" (list (cons 'channel channel) (cons 'ts timestamp)
                                '(text . "uoslack 接続テスト 🧪（編集済み）"))
            (lambda (edited edit-failure)
              (if edit-failure
                  (message "Test post created at %s. Edit failed: %s" timestamp edit-failure)
                (uoslack--show edited nil)))
            t)))))
     t)))

(cl-defstruct uoslack--view
  kind title channel timestamp date term rows cursor selection loading loaded)

(defvar-local uoslack--views nil
  "Stack of views for the current Slack buffer.")

(defvar-local uoslack--remember-position nil)

(defvar-local uoslack--selection-overlay nil)

(defvar-local uoslack--heading-width nil)

(defvar-keymap uoslack-browser-mode-map
  :parent special-mode-map
  "RET" #'uoslack-open-item
  "n" #'uoslack-next-item
  "p" #'uoslack-previous-item
  "g" #'uoslack-refresh
  "q" #'uoslack-back
  "o" #'uoslack-more
  "d" #'uoslack-history-date
  "c" #'uoslack-compose-post
  "r" #'uoslack-compose-reply
  "e" #'uoslack-compose-edit)

(keymap-set uoslack-browser-mode-map "s" #'uoslack-search)

(define-derived-mode uoslack-browser-mode special-mode "Slack"
  "Browse Slack channels, messages, and threads."
  (add-hook 'post-command-hook #'uoslack--highlight-item nil t))

(defun uoslack--row ()
  "Return the item displayed at point."
  (get-text-property (point) 'uoslack-row))

(defun uoslack--row-id (row)
  "Return the channel or message identifier of ROW."
  (or (alist-get 'id row) (alist-get 'ts row)))

(defun uoslack--highlight-item ()
  "Highlight the heading of the item at point."
  (if-let* ((row (uoslack--row)))
      (let* ((start (if (and (> (point) (point-min))
                             (eq row (get-text-property (1- (point)) 'uoslack-row)))
                        (or (previous-single-property-change (point) 'uoslack-row)
                            (point-min))
                      (point)))
             (end (save-excursion
                    (goto-char start)
                    (min (point-max) (1+ (line-end-position))))))
        (unless (overlayp uoslack--selection-overlay)
          (setq uoslack--selection-overlay (make-overlay start end))
          (overlay-put uoslack--selection-overlay 'face 'uoslack-current-item))
        (move-overlay uoslack--selection-overlay start end))
    (when (overlayp uoslack--selection-overlay)
      (delete-overlay uoslack--selection-overlay))))

(defun uoslack--move (direction)
  "Move to the next item in DIRECTION."
  (let ((position (point))
        (current (uoslack--row))
        row)
    (while (and (not row)
                (setq position
                      (if (< direction 0)
                          (previous-single-property-change position 'uoslack-row)
                        (next-single-property-change position 'uoslack-row))))
      (let ((candidate (get-text-property position 'uoslack-row)))
        (unless (eq candidate current) (setq row candidate))))
    (when row
      (goto-char position)
      (uoslack--highlight-item))))

(defun uoslack-next-item ()
  "Move to the next channel or message."
  (interactive)
  (uoslack--move 1))

(defun uoslack-previous-item ()
  "Move to the previous channel or message."
  (interactive)
  (uoslack--move -1))

(defun uoslack--message-heading (row parent)
  "Format a heading for ROW, adding a label when PARENT is non-nil."
  (let* ((timestamp (alist-get 'ts row))
         (time (when timestamp (seconds-to-time (string-to-number timestamp))))
         (count (alist-get 'reply_count row)))
    (concat (when time
              (concat (propertize (format-time-string "%Y-%m-%d" time)
                                  'face 'uoslack-message-date)
                      " "
                      (propertize (format-time-string "%H:%M" time)
                                  'face 'uoslack-message-time)))
            "  " (propertize (or (alist-get 'user row) (alist-get 'username row) "")
                            'face 'uoslack-message-author)
            (when parent (propertize "  親投稿" 'face 'uoslack-message-label))
            (when (and (integerp count) (> count 0))
              (propertize (format "  [%d replies]" count) 'face 'uoslack-message-label)))))

(defun uoslack--window-text-width (window)
  "Return the usable text width of WINDOW in pixels."
  (with-selected-window window
    (pcase-let ((`(,left ,right . ,_) (window-fringes window)))
      (- (window-body-width window t)
         (line-number-display-width t)
         (if (and (display-graphic-p) overflow-newline-into-fringe
                  (> left 0) (> right 0))
             0
           (window-font-width window))))))

(defun uoslack--insert-heading (row parent window)
  "Insert ROW's heading and fill the remaining width of WINDOW with equals signs."
  (let ((start (point)))
    (insert "## " (uoslack--message-heading row parent))
    (let ((end (point)))
      (insert " ")
      (let ((count
             (if window
                 (let ((width (car (window-text-pixel-size window start (point) t))))
                   (insert (propertize "=" 'face 'uoslack-message-divider))
                   (let* ((with-equals (car (window-text-pixel-size window start (point) t)))
                          (equals-width (- with-equals width)))
                     (delete-char -1)
                     (if (> equals-width 0)
                         (/ (- uoslack--heading-width width) equals-width)
                       0)))
               (- uoslack--heading-width
                  (string-width (buffer-substring-no-properties start (point)))))))
        (if (> count 0)
            (insert (propertize (make-string count ?=) 'face 'uoslack-message-divider))
          (delete-region end (point)))))))

(defun uoslack--resize-headings (window)
  "Redraw Slack headings when the width of WINDOW changes."
  (with-current-buffer (window-buffer window)
    (when-let* ((view (car uoslack--views))
                ((not (eq (uoslack--view-kind view) 'channels)))
                ((eq window (get-buffer-window (current-buffer) t)))
                (width (uoslack--window-text-width window))
                ((not (eql width uoslack--heading-width))))
      (setf (uoslack--view-selection view) (uoslack--row-id (uoslack--row)))
      (uoslack--render view))))

(defun uoslack--insert-search-result (text)
  "Insert TEXT with Slack's search markers converted to a face."
  (let ((start 0)
        matched)
    (while (string-match (rx (any #xe000 #xe001)) text start)
      (let ((part (substring text start (match-beginning 0))))
        (insert (if matched (propertize part 'face 'uoslack-search-match) part)))
      (setq matched (= (aref text (match-beginning 0)) #xe000)
            start (match-end 0)))
    (insert (substring text start))))

(defun uoslack--render (view)
  "Display VIEW and restore its selected item."
  (add-hook 'window-size-change-functions #'uoslack--resize-headings nil t)
  (let ((window (get-buffer-window (current-buffer) t))
        (inhibit-read-only t)
        first selected)
    ;; The window-size hook recalculates after a hidden buffer is displayed.
    (setq uoslack--heading-width
          (if window (uoslack--window-text-width window) (window-max-chars-per-line)))
    (erase-buffer)
    (insert (propertize (uoslack--view-title view) 'face 'uoslack-view-heading) "\n\n")
    (dolist (row (uoslack--view-rows view))
      (let ((start (point))
            (id (uoslack--row-id row))
            (parent (and (eq (uoslack--view-kind view) 'thread)
                         (equal (alist-get 'ts row) (uoslack--view-timestamp view)))))
        (unless first (setq first start))
        (when (and id (equal id (uoslack--view-selection view)))
          (setq selected start))
        (if (eq (uoslack--view-kind view) 'channels)
            (insert "#" (alist-get 'name row) "\n")
          (uoslack--insert-heading row parent window)
          (insert "\n")
          (let ((text (or (alist-get 'text row) "")))
            (if (eq (uoslack--view-kind view) 'search)
                (uoslack--insert-search-result text)
              (insert text)))
          (insert "\n"))
        (put-text-property start (point) 'uoslack-row row)
        (when parent (insert (propertize "────────────────\n" 'face 'shadow)))
        (unless (eq (uoslack--view-kind view) 'channels) (insert "\n"))))
    (unless first
      (insert (if (uoslack--view-loading view)
                  "Loading…\n"
                "No items. Press g to refresh.\n")))
    (goto-char (or selected first (point-min)))
    (uoslack--highlight-item)))

(defun uoslack--date-range (date)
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

(defun uoslack--channel-title (view)
  "Return the channel portion of VIEW's title."
  (car (split-string (uoslack--view-title view) " / " t)))

(defun uoslack--view-query (view)
  "Return the Slack API method and parameters for VIEW."
  (let ((channel (uoslack--view-channel view)))
    (pcase (uoslack--view-kind view)
      ('channels
       '("users.conversations" ("types" "public_channel,private_channel")
         ("exclude_archived" "true") ("limit" "100")))
      ('history
       (append (list "conversations.history" (list "channel" channel) '("limit" "15"))
               (when-let* ((date (uoslack--view-date view)))
                 (uoslack--date-range date))))
      ('thread
       (list "conversations.replies" (list "channel" channel)
             (list "ts" (uoslack--view-timestamp view)) '("limit" "15")))
      ('search
       (list "search.messages"
             (list "query" (format "in:%s %s"
                                   (string-remove-prefix "#" (uoslack--channel-title view))
                                   (uoslack--view-term view)))
             '("count" "20") '("highlight" "true"))))))

(defun uoslack--view-page (view response)
  "Return (ROWS . NEXT) for VIEW from a Slack RESPONSE."
  (pcase (uoslack--view-kind view)
    ('search
     (let* ((messages (alist-get 'messages response))
            (paging (alist-get 'paging messages))
            (page (alist-get 'page paging))
            (pages (alist-get 'pages paging)))
       (cons (cl-remove-if-not
              (lambda (match)
                (equal (uoslack--view-channel view)
                       (alist-get 'id (alist-get 'channel match))))
              (alist-get 'matches messages))
             (when (and (integerp page) (integerp pages) (< page (min pages 100)))
               (number-to-string (1+ page))))))
    (_
     (let ((next (alist-get 'next_cursor (alist-get 'response_metadata response))))
       (cons (alist-get (if (eq (uoslack--view-kind view) 'channels)
                            'channels 'messages)
                        response)
             (and (stringp next) (not (string-empty-p next)) next))))))

(defun uoslack--load-view (view &optional more after)
  "Fetch VIEW asynchronously, appending its next page when MORE is set.
If supplied, call AFTER with the failure string or nil, in the active view."
  (when (uoslack--view-loading view)
    (user-error "Slack is already loading this view"))
  (pcase-let* ((`(,method . ,parameters) (uoslack--view-query view))
               (buffer (current-buffer))
               (cursor (and more (uoslack--view-cursor view))))
    (setf (uoslack--view-loading view) t)
    (when (and (eq view (car uoslack--views))
               (not (uoslack--view-rows view)))
      (uoslack--render view))
    (condition-case err
        (uoslack--request
         method (if cursor
                    (append parameters
                            (list (list (if (eq (uoslack--view-kind view) 'search)
                                           "page" "cursor")
                                        cursor)))
                  parameters)
         (lambda (response failure)
           (setf (uoslack--view-loading view) nil)
           (when (buffer-live-p buffer)
             (with-current-buffer buffer
               (when (memq view uoslack--views)
                 (let ((active (eq view (car uoslack--views))))
                   (if failure
                       (when active
                         (unless (uoslack--view-rows view) (uoslack--render view))
                         (message "%s" failure))
                     (let ((page (uoslack--view-page view response)))
                       (when-let* ((selection (and active (uoslack--row-id (uoslack--row)))))
                         (setf (uoslack--view-selection view) selection))
                       (setf (uoslack--view-rows view)
                             (append (when more (uoslack--view-rows view)) (car page))
                             (uoslack--view-cursor view) (cdr page)
                             (uoslack--view-loaded view) t)
                       (when active
                         (uoslack--render view)
                         (unless after (uoslack--save-position view)))))
                   (when (and active after) (funcall after failure))))))))
      (error
       (setf (uoslack--view-loading view) nil)
       (unless (uoslack--view-rows view) (uoslack--render view))
       (signal (car err) (cdr err))))))

(defun uoslack--open-view (view &optional after)
  "Open VIEW in the current Slack buffer, calling AFTER on completion."
  (when-let* ((previous (car uoslack--views)))
    (setf (uoslack--view-selection previous) (uoslack--row-id (uoslack--row))))
  (push view uoslack--views)
  (uoslack--load-view view nil after))

(defun uoslack--position-file ()
  "Return the local file used to remember the last Slack location."
  (expand-file-name "uoslack-position.json" user-emacs-directory))

(defun uoslack--save-position (view)
  "Remember the channel and optional parent timestamp of a loaded VIEW."
  (when (and uoslack--remember-position (uoslack--view-loaded view)
             (memq (uoslack--view-kind view) '(history thread)))
    (condition-case nil
        (let* ((file (uoslack--position-file))
               (directory (file-name-directory file))
               (position (list (cons 'channel (uoslack--view-channel view))))
               temp)
          (when-let* ((timestamp (uoslack--view-timestamp view)))
            (push (cons 'thread timestamp) position))
          (make-directory directory t)
          (unwind-protect
              (progn
                (setq temp (make-temp-file (expand-file-name ".uoslack-" directory)))
                (with-temp-file temp (insert (json-serialize position)))
                (rename-file temp file t)
                (setq temp nil))
            (when temp (delete-file temp))))
      (file-error (message "Could not save the Slack viewing position")))))

(defun uoslack--read-position ()
  "Read the saved Slack position, if available."
  (condition-case nil
      (with-temp-buffer
        (let ((file (uoslack--position-file)))
          (insert-file-contents
           (if (file-exists-p file) file
             (expand-file-name "app-slack-position.json" user-emacs-directory))))
        (let ((position (json-parse-buffer :object-type 'alist)))
          (when (listp position) position)))
    (error nil)))

(defun uoslack--restore-history (root channel name timestamp)
  "Restore CHANNEL and optional TIMESTAMP above ROOT using NAME."
  (let ((history (make-uoslack--view :kind 'history :title (concat "#" name)
                                       :channel channel :selection timestamp)))
    (uoslack--open-view
     history
     (lambda (failure)
       (cond
        (failure
         (pop uoslack--views)
         (uoslack--render root))
        ((stringp timestamp)
         (uoslack--open-thread
          history timestamp nil
          (lambda (thread-failure)
            (when thread-failure
              (pop uoslack--views)
              (uoslack--render history))))))))
    (setf (uoslack--view-selection root) channel)))

(defun uoslack--restore-position (root)
  "Restore the previously visited channel and thread above ROOT."
  (let* ((position (uoslack--read-position))
         (channel (alist-get 'channel position))
         (timestamp (alist-get 'thread position))
         (buffer (current-buffer)))
    (when (and (stringp channel) (not (string-empty-p channel)))
      (uoslack--request
       "conversations.info" (list (list "channel" channel))
       (lambda (response failure)
         (when (buffer-live-p buffer)
           (with-current-buffer buffer
             (when (eq root (car uoslack--views))
               (let ((name (alist-get 'name (alist-get 'channel response))))
                 (cond
                  (failure (message "Could not restore Slack channel: %s" failure))
                  ((stringp name)
                   (uoslack--restore-history root channel name timestamp))))))))))))

;;;###autoload
(defun uoslack ()
  "Browse the Slack channels associated with your user OAuth token."
  (interactive)
  (switch-to-buffer (get-buffer-create "*Slack*"))
  (unless (derived-mode-p 'uoslack-browser-mode)
    (uoslack-browser-mode))
  (setq uoslack--remember-position t)
  (unless uoslack--views
    (let ((root (make-uoslack--view :kind 'channels :title "Slack channels")))
      (uoslack--open-view root)
      (uoslack--restore-position root))))

(defun uoslack--open-thread (view timestamp &optional selection after)
  "Open the thread at TIMESTAMP in VIEW, selecting SELECTION if present."
  (uoslack--open-view
   (make-uoslack--view :kind 'thread :channel (uoslack--view-channel view)
                         :timestamp timestamp :selection selection
                         :title (concat (uoslack--channel-title view) " / Thread"))
   after))

(defun uoslack-search (term)
  "Search for TERM in the current Slack channel, including replies."
  (interactive (list (read-string "Search this Slack channel: ")))
  (let ((view (car uoslack--views)))
    (unless (uoslack--view-channel view) (user-error "Open a channel first"))
    (when (string-blank-p term) (user-error "Enter search terms"))
    (uoslack--open-view
     (make-uoslack--view :kind 'search :channel (uoslack--view-channel view)
                           :term (string-trim term)
                           :title (concat (uoslack--channel-title view) " / Search: " term)))))

(defun uoslack--open-search-match (view row)
  "Open ROW from search VIEW in its thread or in Slack."
  (let* ((permalink (alist-get 'permalink row))
         (url (and (stringp permalink) (url-generic-parse-url permalink)))
         (query (and url (cdr (url-path-and-query url))))
         (parent (or (alist-get 'thread_ts row)
                     (cadr (assoc "thread_ts" (and query (url-parse-query-string query)))))))
    (cond
     ((and (stringp parent) (not (string-empty-p parent)))
      (uoslack--open-thread view parent (alist-get 'ts row)))
     ((and url (equal (url-type url) "https")
           (string-suffix-p ".slack.com" (or (url-host url) "")))
      (browse-url permalink))
     (t (user-error "Slack did not return a link to this search result")))))

(defun uoslack-open-item ()
  "Open the channel or thread at point."
  (interactive)
  (let ((view (car uoslack--views))
        (row (uoslack--row)))
    (unless row (user-error "Move to a channel or message first"))
    (pcase (uoslack--view-kind view)
      ('channels
       (uoslack--open-view
        (make-uoslack--view :kind 'history :channel (alist-get 'id row)
                              :title (concat "#" (alist-get 'name row)))))
      ('history
       (uoslack--open-thread view (or (alist-get 'thread_ts row) (alist-get 'ts row))))
      ('search (uoslack--open-search-match view row))
      ('thread (user-error "This message is already in a thread")))))

(defun uoslack-history-date (date)
  "Open the current channel's history for DATE in local time."
  (interactive (list (read-string "Date (YYYY-MM-DD): " (format-time-string "%Y-%m-%d"))))
  (let ((view (car uoslack--views)))
    (unless (eq (uoslack--view-kind view) 'history)
      (user-error "Open a channel first"))
    (uoslack--date-range date)
    (uoslack--open-view
     (make-uoslack--view :kind 'history :channel (uoslack--view-channel view)
                           :date date :title (concat (uoslack--channel-title view) " / " date)))))

(defun uoslack-refresh ()
  "Reload the first page of the current Slack view."
  (interactive)
  (uoslack--load-view (car uoslack--views)))

(defun uoslack-more ()
  "Append the next page to the current Slack view."
  (interactive)
  (let ((view (car uoslack--views)))
    (unless (uoslack--view-cursor view) (user-error "No more items"))
    (uoslack--load-view view t)))

(defun uoslack-back ()
  "Return to the preceding Slack view or close the window's Slack buffer."
  (interactive)
  (if (cdr uoslack--views)
      (progn
        (pop uoslack--views)
        (uoslack--render (car uoslack--views))
        (when-let* ((location (cl-find-if (lambda (view)
                                           (memq (uoslack--view-kind view) '(history thread)))
                                         uoslack--views)))
          (uoslack--save-position location)))
    (setq uoslack--views nil)
    (quit-window)))

(cl-defstruct uoslack--draft
  operation source view channel-name timestamp body-start sending)

(defvar-local uoslack--draft nil)

(defvar-keymap uoslack-compose-mode-map)

(keymap-set uoslack-compose-mode-map "C-x C-s" #'uoslack-send)
(keymap-set uoslack-compose-mode-map "C-x C-k" #'uoslack-discard)

(define-derived-mode uoslack-compose-mode text-mode "Slack Compose"
  "Compose a Slack post, reply, or edit."
  (setq-local buffer-offer-save nil))

(defun uoslack--thread-parent (view)
  "Return the loaded parent message of thread VIEW."
  (cl-find (uoslack--view-timestamp view) (uoslack--view-rows view)
           :key #'uoslack--row-id :test #'equal))

(defun uoslack--compose (operation view &optional parent original)
  "Open a draft for OPERATION in VIEW, showing PARENT and ORIGINAL when given."
  (let ((source (current-buffer))
        (channel-name (uoslack--channel-title view)))
    (switch-to-buffer (generate-new-buffer "*Slack compose*"))
    (uoslack-compose-mode)
    (insert (format "%s in %s\n" (capitalize (symbol-name operation)) channel-name))
    (when parent
      (insert "\nThread parent:\n" (or (alist-get 'text parent) "") "\n"))
    (when original
      (insert "\nOriginal message:\n" (or (alist-get 'text original) "") "\n"))
    (insert "\nMessage:\n")
    (add-text-properties (point-min) (point)
                         '(read-only t face uoslack-compose-context
                           rear-nonsticky (read-only face)))
    (setq uoslack--draft
          (make-uoslack--draft :operation operation :source source :view view
                                 :channel-name channel-name :body-start (point)
                                 :timestamp (alist-get 'ts (or original parent))))
    (when original
      (insert (or (alist-get 'text original) ""))
      (goto-char (uoslack--draft-body-start uoslack--draft)))
    (setq buffer-undo-list nil)))

(defun uoslack-compose-post ()
  "Compose a new top-level message in the current channel."
  (interactive)
  (let ((view (car uoslack--views)))
    (unless (uoslack--view-channel view) (user-error "Open a channel first"))
    (uoslack--compose 'post view)))

(defun uoslack-compose-reply ()
  "Compose a reply to the current thread or selected parent message."
  (interactive)
  (let* ((view (car uoslack--views))
         (parent (pcase (uoslack--view-kind view)
                   ('thread (uoslack--thread-parent view))
                   ('history (uoslack--row))))
         (timestamp (alist-get 'ts parent))
         (thread (alist-get 'thread_ts parent)))
    (unless timestamp (user-error "Select a message or wait for the thread to load"))
    (when (and thread (not (equal thread timestamp)))
      (user-error "Open the thread first to see its parent"))
    (uoslack--compose 'reply view parent)))

(defun uoslack-compose-edit ()
  "Verify ownership and compose an edit to the selected message."
  (interactive)
  (let* ((view (car uoslack--views))
         (row (uoslack--row))
         (timestamp (alist-get 'ts row))
         (author (alist-get 'user row))
         (parent (when (eq (uoslack--view-kind view) 'thread)
                   (uoslack--thread-parent view)))
         (source (current-buffer))
         (window (selected-window)))
    (unless (and (memq (uoslack--view-kind view) '(history thread)) timestamp author)
      (user-error "Select a message in the channel history or thread to edit"))
    (uoslack--request
     "auth.test" nil
     (lambda (identity failure)
       (cond
        (failure (message "%s" failure))
        ((not (equal author (alist-get 'user_id identity)))
         (message "Only messages from your Slack user can be edited"))
        ((and (eq window (selected-window)) (eq source (window-buffer window)))
         (with-current-buffer source
           (when (and (eq view (car uoslack--views))
                      (equal timestamp (uoslack--row-id (uoslack--row))))
             (uoslack--compose 'edit view (unless (eq parent row) parent) row))))))
     t)))

(defun uoslack--finish-send (draft buffer failure)
  "Complete sending DRAFT from BUFFER or report FAILURE."
  (setf (uoslack--draft-sending draft) nil)
  (if failure
      (progn
        (when (buffer-live-p buffer)
          (with-current-buffer buffer (setq buffer-read-only nil)))
        (message "Slack send failed: %s. Check Slack before retrying" failure))
    (let ((source (uoslack--draft-source draft))
          (view (uoslack--draft-view draft)))
      (when (and (eq buffer (window-buffer)) (buffer-live-p source))
        (switch-to-buffer source))
      (when (buffer-live-p buffer) (kill-buffer buffer))
      (message "Slack message saved")
      (when (buffer-live-p source)
        (with-current-buffer source
          (when (and (memq view uoslack--views) (not (uoslack--view-loading view)))
            (condition-case nil
                (uoslack--load-view view)
              (error (message "Slack message saved. Press g to refresh")))))))))

(defun uoslack-send ()
  "Send the current draft to its original destination.
Ask first when `uoslack-confirm-send' is enabled."
  (interactive)
  (let* ((draft uoslack--draft)
         (operation (uoslack--draft-operation draft))
         (timestamp (uoslack--draft-timestamp draft))
         (body (buffer-substring-no-properties (uoslack--draft-body-start draft) (point-max)))
         (channel (uoslack--view-channel (uoslack--draft-view draft)))
         (method (if (eq operation 'edit) "chat.update" "chat.postMessage"))
         (parameters (append (list (cons 'channel channel) (cons 'text body))
                             (pcase operation
                               ('edit (list (cons 'ts timestamp)))
                               ('reply (list (cons 'thread_ts timestamp))))))
         (buffer (current-buffer)))
    (when (uoslack--draft-sending draft) (user-error "Slack is already sending this draft"))
    (when (string-blank-p body) (user-error "Enter a message first"))
    (when (or (not uoslack-confirm-send)
              (yes-or-no-p (format "%s in %s%s? "
                                   (capitalize (symbol-name operation))
                                   (uoslack--draft-channel-name draft)
                                   (if timestamp (format " (%s)" timestamp) ""))))
      (setf (uoslack--draft-sending draft) t)
      (setq buffer-read-only t)
      (condition-case err
          (uoslack--request method parameters
                              (lambda (_response failure)
                                (uoslack--finish-send draft buffer failure))
                              t)
        (error
         (setf (uoslack--draft-sending draft) nil)
         (setq buffer-read-only nil)
         (signal (car err) (cdr err)))))))

(defun uoslack-discard ()
  "Discard the current unsent draft after confirmation."
  (interactive)
  (when (uoslack--draft-sending uoslack--draft)
    (user-error "Slack is already sending this draft"))
  (when (yes-or-no-p "Discard this Slack draft? ")
    (let ((buffer (current-buffer))
          (source (uoslack--draft-source uoslack--draft)))
      (when (buffer-live-p source) (switch-to-buffer source))
      (kill-buffer buffer))))

(provide 'uoslack)
;;; uoslack.el ends here
