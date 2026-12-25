import { DirectMessages, directAddress } from './direct-messages.mjs';
import { PersonPage, privatePartner } from './person-pages.mjs';
import { payloadShipment, pendingPayload, releasePayloadStage, retainWaitingRoots, visibleWaitTotal, waitTotal, waitWords } from './dossier-waits.mjs';
import { actorChoice, actorId, actorName, opaquePersonId } from './actor-names.mjs';
import { delegationLabel, messageWriter } from './message-attribution.mjs';
import { afterPaint, holdAfterPaint } from './after-paint.mjs';
import { TopicPins, picturePagePin } from './topic-pins.mjs';
import { ActionTimings, TopicOpeningTiming, actionReporter, finishUnpainted, timingCall } from './action-timing.mjs';
import { attachmentActions, bindAttachmentMenu, configureAttachmentMenus, fileOpenActions, openAttachment, paintSentAttachmentTiles, removedAttachmentText, sentFileTile } from './attachment-open.mjs';
import { fileArchive } from './image-rail-menu.mjs';
let actionTimings = null;
const appStarted = globalThis.performance?.now() ?? 0;
const beginTiming = kind => timingCall(actionTimings, 'begin', kind);
import { paintPendingSends, pendingSendVisual, pendingSendReplyTo, pendingSendOf, adoptPendingSend, reconcilePlacedSend, clearPendingSends, hasPendingSendCards, keepPendingSendPlace } from './pending-sends.mjs';
import { sendFailureReason } from './send-failure.mjs';
import { paintAnswerLinks, paintCardWords, cardWordOptions } from './message-card-content.mjs';
import { clearDesignedCard, paintDesignedCard, placeDesignedCard } from './designed-card.mjs';
import { openCardRedesign } from './card-redesign.mjs';
import { paintReleaseCard, deferReleaseCard } from './release-card.mjs';
import { MessageChanges } from './message-changes.mjs';
import { readNamedMessagePages } from './named-message-reads.mjs';
import { OlderFeed } from './older-feed.mjs';
import { NOTICE_DOCK_ROOT, OpenDossiers } from './open-dossiers.mjs';
import { topicCloseUI } from './topic-close-ui.mjs';
import { QuestionStates, configureQuestionStates, questionOf, questionPill, Resolutions, terminalQuestion } from './question-state.mjs';
import { DiscardReview, copyId, readableCopy, pendingReplies, discardCopy, canClear, clearEarlierReply, earlierId, settledReply } from './recovery-discard.mjs';
import { reviewDifferences } from './review-differences.mjs';
import { railDensity } from './rail-density.mjs';
import { railPrefs } from './rail-prefs.mjs';
import { railHotkeysFor } from './rail-hotkeys.mjs';
import { CardReplies } from './card-replies.mjs';
import { morphReply, replyMorphStart, replyPill } from './reply-pill.mjs';
import { CoverAsks } from './cover-ask.mjs';
import { SendHistory } from './send-history.mjs';
import { holdsWriting, noWriting, written, WRITING_FIELDS } from './editor.mjs';
import { same } from './cleanup.mjs';
import { replyTarget, paintReplyTarget, confirmReplyTarget } from './reply-target.mjs';
import { MentionNotices } from './mention-notices.mjs';
import { notebookDeleteUI } from './notebook-delete-ui.mjs';
import { finishPageNotice, PageToasts } from './page-notices.mjs';
import { ReadNotices, displayRead, displayView } from './read-notices.mjs';
import { CommandChecks } from './command-checks.mjs';
import { panes } from './panes.mjs';
import { fileDossierKey, readerMessageKey } from './pane-keys.mjs';
import { ARCHIVE_KEYS, COVER_REQUEST_KEY, FILE_TO_WIKI_KEYS, PUT_AWAY, dossierReplyMenuItem, markDoneMenuItem, stackMenuItems } from './stack-menu-items.mjs';
import { outcomeMenuItems } from './outcome-menu-items.mjs';
import { consumeMenuRoute, contestedWikiTarget } from './menu-route.mjs';
import { completionChoice, completionTarget, readCompletion } from './wiki-completion.mjs';
import { writeTopicOnArrival } from './topic-writing.mjs';
import { menuDoor } from './outline-menus.mjs';
import { noteAt } from './press-note.mjs';
import { configureCoverAnswers } from './cover-answers.mjs';
import { clearAnswerFeedbackReply, hasLocalWaitCountFeedback, topicWaitFeedback, waitingAnswered } from './answer-feedback.mjs';
import { canSnooze, openSnooze, sendTimer, wakeAsk } from './ask-snooze.mjs';
import { AskChoices, snoozeOwner, configureAskChoices, paintChoiceRows, removeChoiceReply, repaintChoiceNotices } from './ask-choice-controls.mjs';
import { configureCoverRefresh, dossierCoverUpdateMenuItem, firstCoverMenuItem, refreshControl, updateMenuItem, messageUpdateActivity, messageUpdateHost, messageWindowUpdate } from './cover-refresh.mjs';
import { focusCoverAction, refreshRunReplies, runServices } from './cover-actions.mjs';
import { mountFeedFences } from './feed-fence-copy.mjs';
import { keepLineRoom } from './line-room.mjs';
import { foregroundRead } from './cleanup.mjs';
import { Api, Deadline, repeatBusyRead, isPictureAttachment, notAnswering, unreached, answeredSince, heard, follow, notTaken, NOT_TAKEN, sessionRefused } from './api.mjs';
import { openJournal } from './journal.mjs';
import { EditorRegistry } from './app-session.mjs';
import { Reader } from './reader.mjs';
import { InlineComposer } from './inline-composer.mjs';
import { TopicWheelhouse, outcomeHeading } from './wheelhouse.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { caughtUpDossierPage, oneDossierQueueFor, OneDossierWorkflow } from './one-dossier-workflow.mjs';
import { reducedWritingViewport } from './compose-bar.mjs';
import { OutcomePencil } from './outcome-pencil.mjs';
import { PRIOR_PUBLICATION_NOTICE } from './session.mjs';
import { currentImages, samePin, uploadWork, refusedCopyAtDraft, refusedAtDraft } from './upload-state.mjs';
import { typingField } from './writing-input.mjs';
import { captureInteraction, interactionTarget, observeFlowChildren, trackInteractionLayout, watchReadingIntent } from './interaction-anchor.mjs';
import { continuingWheelSwipe } from './message-fold-swipe.mjs';
import { Freshness, initialViews, actorBaseline, readFailure, checkedView, bindingOf, changesPage } from './freshness.mjs';
import { OutcomeChanges, outcomeReads } from './outcome-refresh.mjs';
import { OutlineReturn } from './outline-return.mjs';
import { recordedActionRefresh } from './recorded-refresh.mjs';
import { DossierHeads, positionOf } from './stack-order.mjs';
import { TopicViews, followEdits } from './topic-views.mjs';
import { visitNewFor, paintVisitNew } from './visit-new.mjs';
import { captureArchivedNew } from './archive-new.mjs';
import { resolveTopicLink, topicLinkNeedsLookup } from './topic-link-route.mjs';
import { answerDismissalArgs, openingTopic, readTopicOpening } from './topic-opening.mjs';
import { readBuildUnread } from './things-rail.mjs';
import { readTopicList, readOutcomeUnread, pencilTarget, TopicPages, WorkspacePages, TopicNavigation, TopicRail, parseRoute, routeHref, routeKey, topicTarget, topicAgentsTarget, topicWikiTarget, isKnowledgeRoute, followPlainLink, paintChanged, changedSince, writingImagesAttached, firstActiveQuestionOf, questionOf as topicQuestionOf } from './topic-navigation.mjs';
import { ImagePage } from './image-page.mjs';
import { OnboardingPrompt } from './onboarding.mjs';
import { OutcomeRail } from './outcomes.mjs';
import { paintAlsoWaiting, paintStanding, paintStandingFailed } from './outcome-light.mjs';
import { keptToRead } from './outcome-light-words.mjs';
import { paintKeptLine, sendEnd } from './outcome-end.mjs';
import { OutcomeReferences } from './outcome-references.mjs';
import { OutcomeTopicCards } from './outcome-topic-cards.mjs';
import { OutcomePageLayout } from './outcome-page-layout.mjs';
import { OutcomeTags } from './outcome-tags.mjs';
import { NotebookViews } from './notebook-view.mjs';
import { openIntentJournal } from './intent-journal.mjs';
import { OpeningDraft } from './opening.mjs';
import { OpeningView, UnfinishedOpenings } from './opening-view.mjs';
import { openOpeningStore } from './opening-store.mjs';
import { OutcomeCreation } from './creation.mjs';
import { CreateOutcomeView, showUnfinished } from './creation-view.mjs';
import { ReadThrough, sightingArgs } from './read-through.mjs';
import { Live, liveOffered, refreshesContent, refreshesReading, reloader } from './live.mjs';
import { railReadOrder } from './rail-read-order.mjs';
import { ChangeRefresh, changeDriven } from './change-reads.mjs';
import { Attention } from './attention.mjs';
import { TopicStatePanel, activeAskFor, paintWaiting, managesTopic, organises, topicUpdateEnvelope } from './topic-state.mjs';
import { paintTopicHeader, paintWorkspaceName } from './topic-header.mjs';
import { appendOutside, OutsideAgentCard, outsideAudience, paintOutsideWarning } from './outside-agent.mjs';
import { OutsideAgentInvite } from './outside-agent-invite.mjs';
import { answerCountWords, TopicHeaderBar } from './topic-header-bar.mjs';
import { SingleDossierView } from './single-dossier.mjs';
import { outcomeColors } from './outcome-colors.mjs';
import { TopicSettings } from './topic-settings.mjs';
import { repaintTimes, timeNode, watchDays } from './times.mjs';
import { followTopicLabel, followTopicDescription, PeoplePanel, fillNames, readDirectory, readMembers } from './people.mjs';
import { markMentionSeat } from './mention-pick.mjs';
import { rememberActorHistory, rememberActorStatus, retiredName } from './retired-actors.mjs';
import { NotebookCreate } from './notebook-create.mjs';
import { OneLine, OutcomeStart, TopicStart, lineFromButton, firstSentence } from './quick-create.mjs';
import { PurposeLine } from './outcome-purpose.mjs';
import { HeadlessSeatControl } from './headless-seat.mjs';
import { Marks, paintMarkButton, paintAuthor, marksWords, carriesOf, paintNoteCorner } from './marks.mjs';
import { paintReplyLine } from './replies.mjs';
import { placeNewLine } from './unanswered.mjs';
import { betweenOthers, foldCard, cardIn, foldedWordsRevision, paintFold, paintFoldWords, paintOwnNoteFold, opened } from './fold.mjs';
import { MessageEditWriting, messageEditStore, mayEdit, revisionOf, wasEdited } from './message-edit-writing.mjs';
import { MessageEdit, focusMessageEdit, messageEditPoint, messageEditSurface } from './message-edit.mjs';
import { ownWithdrawnQuestion, withdrawalItem, paintWithdrawal, Withdrawals, learnWithdrawal } from './question-withdrawal.mjs';
import { removalItem, paintRemoval, readRemoval, Removals } from './message-removal.mjs';
import { cardClass, paintCardColor, defaultColor, messageColor, paneClass } from './author-colors.mjs';
import { paintWhisperAuthor, mayStartFrom } from './whisper-choice.mjs';
import { AgentColors } from './colors.mjs';
import { OutcomeColorPicker } from './outcome-color-picker.mjs';
import { OutcomeTitle } from './outcome-title.mjs';
import { openColorPicker } from './color-picker.mjs';
import { PageReads } from './page-reads.mjs';
import { PageHere } from './page-here.mjs';
import { imageStandIns } from './deck.mjs';
import { CONVERSATION_NOTE, paintAbout, paintAsksYou, paintConversationItem, conversationDestination, paintAnswerers, switchWriting, PLACE as CONVERSATION_PLACE } from './outcome-conversation.mjs';
import { WakeLights } from './wake-lights.mjs';
import { OutcomeScope, placeBrand } from './outcome-scope.mjs';
import { linkWords, openLinksWith, nameTopicsWith, resolveIdsWith, shareLinksFrom, messageLink, pageLink } from './links.mjs';
import { closeOnOutsideClick } from './dismiss.mjs';
import { PipelinePage, PipelineRow, paintPipelineLine, pipelineHref, titleLine } from './pipeline.mjs';
import { firstLine } from './pipeline-words.mjs';
import { HealthPage } from './health.mjs';
import { followTeamCommits, HealthTeamLink, loadTeamAgentDay, loadTeamCardViews, showTeamLoadFailure, TeamPage } from './team-page.mjs';
import { topicHasNoDossiers, topicWorker } from './topic-agent-roster.mjs';
import { glyph } from './glyphs.mjs';
import { PeopleAdminPage } from './people-admin-page.mjs';
import { WorkThroughPage } from './work-through.mjs';
import { NotebookPage } from './notebook-page.mjs';
import { NotebookWindows } from './notebook-windows.mjs';
import { NotebookRailMenu } from './notebook-rail-menu.mjs';
import { notebookTransferDrag } from './notebook-transfer-drag.mjs';
import { NotebookSheet, notebookDockWanted, returning as notebookReturning } from './notebook-sheet.mjs';
import { HealthLight } from './health-light.mjs';
import { releaseToastsFor } from './release-toasts.mjs';
import { phoneCheck } from './phone-check.mjs';
import { MeasurementsPage, OutcomeTargets, paintTopicTarget } from './targets.mjs';
import { ToolPage, OutcomeTools, ToolsRail, TopicTools } from './skills.mjs';
import { openDossierMove } from './dossier-move.mjs';
import { MovedDossiers } from './moved-dossiers.mjs';
import { MessageMenu, openMessageMenu, copyText, copyLinkWithNotice, COPY_REFUSED } from './message-menu.mjs';
import { openDossierTagPicker, railTagRowSelector } from './dossier-tag-picker.mjs';
import { RailMenuCommands } from './rail-menu-commands.mjs';
import { openNotebookMenu, notebookReaderMenuItems } from './notebook-menu.mjs';
import { NotebookStarts } from './notebook-start.mjs';
import { DossierSelectionQuote } from './dossier-selection-quote.mjs';
import { MessageWindows } from './message-windows.mjs';
import { ImageWindows } from './image-windows.mjs';
import { keepWindowScroll } from './window-scroll.mjs';
import { configureImageWindows, messagePictures, openImageTab, stashPictureRun, takePictureRun } from './image-window-links.mjs';
import { teamCardReader, WindowAgentCard } from './window-agent-card.mjs';
import { dossierRailRow } from './dossier-selection.mjs';
import { NotebookPassages } from './notebook-passages.mjs';
import { NotebookQuoteTransfer } from './notebook-quote-transfer.mjs';
import { paintEmojiChips, paintMessageEmoji } from './emoji-reactions.mjs';
import { Reactions, learnReactions, paintReaderThumb, paintReaderReactions, paintReactions, mayAnswer, thumbed, answerOf } from './reactions.mjs';
import { CardScroll } from './card-scroll.mjs';
import { InteractionGuide, asksForGuide } from './interaction-guide.mjs';
// How a topic reads (docs/topic-reading.md): read cards, quiet agent talk, replies and stacks, formatted words.
import { agentTalk, readNow, learnReply, learnAnswered, paintAwaiting, paintEditAskTo, paintReading, seenRanges, wakeOnPress } from './card-reading.mjs';
import { captureRecordFolds, recordFoldAnchor, animateRecordFolds, closeCoverGap } from './fold-motion.mjs';
import { entries, entryOf, lineSeq, reveal, revealPendingQuestion, headClick, foldedClick, stackState, stackPage, shownView, drawn, paintHeadCarries, paintFolderColors, fillFrom, paintFloatingFolded, paintFoldedNames, checkDossierNew, forgetStackMessages, readingLatest, firstCoverReading, recordHistoryReading, regroupDossierAfterReply, holdVisibleReplyPlaces, forgetSeenReplyOffers, releaseReplyPlaces, replyPlaceVisible } from './reply-stacks.mjs';
import { cardImages, paintCardImages, layoutCardPictures, adoptCardImages, dropCardImages } from './card-images.mjs';
import { openThumbnail, paintThumb, readInTurn, setInlineImageRatio } from './image-pick.mjs';
import { PencilResearch } from './pencil-research.mjs';
import { newestNew, rowFolded, stackCover, stackName } from './stack-order.mjs';
import { StackFeed, stackActEnvelope } from './stack-feed.mjs';
import { noticeChange, noticeDisabled, noticeRetry, updateNoticeControls } from './notice-actions.mjs';
import { attachmentTitle, dossierPreview, messagePreview } from './message-preview.mjs';
import { linkURL } from './workspace-links.mjs';
import { parseDeck } from './deck.mjs';
import { cardDetails } from './card-details.mjs';
import { PressHold } from './press-hold.mjs';
import { readerSteps } from './stack-order.mjs';
import { headerClick, refreshFoldCue, dossierHandle, preparedDossierOf, wholeFoldedReplies } from './reply-stacks.mjs';
import { revealSelection, scrollPadding } from './reveal.mjs';
import { deferFencePaint } from './fence-copy.mjs';
import { clipboardSelection, clipboardWords, copyWordsChoice, hasClipboardWords, notebookClipboard } from './copy-words.mjs';
import { TopicSharedLinks } from './topic-shared-links.mjs';
import { revealCoverDetails } from './cover-sections.mjs';
import { configureCoverActions, copyOfCover, coverLead, coverOf, coverSheet, paintSharedCoverLinks, refreshAnswerCover, sameCoverPicture } from './dossier-cover.mjs';
import { installCoverQuote } from './cover-quote-selection.mjs';
import { drawnRevision, drawnText, formatWords, proseIdOffsets, placeInlineReplyMarker, redrawMessageWords } from './message-format.mjs';
import { finishNewPersonTextDisplay, TextDisplayPreferences } from './text-display-rules.mjs';
import {ParagraphSwitch} from './paragraph-switch.mjs';
import { shell } from './rails.mjs';
import { movesInPlace } from './in-place-navigation.mjs';
import { SessionRenewal } from './session-renewal.mjs';
import { endPeopleSession } from './person-account.mjs';
import { endOperatorGrant, operatorWriting } from './operator-delegation.mjs';
import { guardPeopleHistory, guardPeopleIdentity, showPeopleSignedOut } from './people-signed-out.mjs';
import { changePeopleSession, readPeopleSessionMarker } from './people-session-change.mjs';
import { connectionRow, failedRefresh, showLine, showLineVisibility, lineText } from './lines.mjs';

// Each page is one run of this module (in-place-navigation.mjs). A run that a
// move in place has ended finds its own elements still, so work it had under
// way lands there and never on the page that followed it.
let retired = null, notebookSheet = null, outcomeColorPicker = null, outcomeTitle = null, mentionNotices = null, dossierTags = null, wikiFiling = null, dossierLift = null;
let notebookWindows = null;
const $ = id => retired?.get(id) ?? document.getElementById(id);
let topicPins = null;
let outcomePageLayout = null, outcomeWheelhouse = null, topicClosing = null, notebookDeleting=null, olderFeed = null, paragraphSwitch=null, openDossiers = null;
let teamRefresh = null;
let topicAgents = null, windowAgentCard = null, imageWindows = null, stopImageUpdates = null, forYouWindow = null, stopForYouActivation = null;
let topicKnowledge = null;
let topicKnowledgeHost = null;
let topicKnowledgeOpening = null;
let topicTabScroll = null;
let pendingKnowledgeActions = null;
let phoneTopicWaits = 0, topicAnswerCount = 0;
const agentsReloadKey = 'agents-reload';
let agentsReloadArrival = readAgentsReload();
const thisRun = shell.begin({ open: (target, title, options) => openDestination(target, title, null, false, options), retire: ids => { personPage?.dispose(); document.body.removeAttribute('data-outcome-conversation'); topicPins?.dispose(); stopForYouActivation?.(); forYouWindow?.dispose(); closeTopicKnowledge(true); wikiFiling?.close(); dossierLift?.close(); desktopTopicBar?.dispose(); participantsPanel?.clearTopicUndo(); stopImageUpdates?.(); imageWindows?.dispose(); closeWindowAgentCard(); closeTopicAgents(false, { force: true }); teamRefresh?.dispose(); stopPeopleAdminSessionCheck?.(); peopleAdminPage?.leave(); dossierTags?.close(); actionTimings?.dispose(); anchorWatch?.stop(); roomy?.(); roomy = null; clearPendingSends(ids.get('messages')); retired = ids; clearConnectionRows(ids); if (messageEdit && !messageEdit.presentation) leaveEdit(messageEdit, { closing: true }); dropCardDocuments(); olderFeed?.dispose(); openDossiers?.dispose(); singleDossier?.wheelhouse?.clear(); mentionNotices?.dispose(); notebookWindows?.dispose(); notebookSheet?.retire(); outcomeColorPicker?.dispose(); conversationMenu?.close(false); outcomeTitle?.dispose(); outcomeReferences?.dispose(); outcomeWheelhouse?.clear(); outcomePageLayout?.dispose(); outcomePencil?.dispose(); paragraphSwitch?.dispose(); },
  connectionNotice: text => {
    if (!releaseToasts) return false;
    releaseToasts.transport('opening', text, () => {
      if (shell.retryBuild && !releaseToasts.gap?.proven) shell.retryBuild();
      else releaseToasts.retry();
    });
    return true;
  },
  updated: reload => updatedNotice(reload), refused: why => { shell.stayed(); stayedWhy(why); } });
shell.guardBackgroundReload(() => document.querySelector('.stack-rename-input[data-unprotected-writing]') !== null ||
  panes.outline?.topicRename?.hasWriting || panes.things?.links?.hasUnprotectedWriting);
keepWindowScroll($('message-windows'), $('reader'));
// The901 shell restores the foot and separator from copies for each run.
railDensity();
const deviceSettings = railPrefs(document);
const guide = new InteractionGuide(deviceSettings.openHelp);
const node = (tag, text, className) => {
  const element = document.createElement(tag); if (text !== undefined) element.textContent = text;
  if (className) element.className = className; return element;
};
const button = (label, action) => { const element = node('button', label); element.type = 'button'; element.onclick = () => run(action); return element; };
// Hand the original error to the connection filter before choosing a toast.
let pageToasts;
const status = (what, tone, owner) => {
  if (!retired) showLine($('app-status'), what, { tone, owner });
};
const blockingStatus = what => showLine($('app-status'), what, { inline: true });
function removalNotice(words, item, phase) {
  const owner = 'removal:' + item.id;
  if (reader?.dialog.open && registry?.current?.source?.source_ref?.id === item.id) {
    if (phase !== 'progress') status('', 'done', owner);
    return reader.notice(words);
  }
  // Retract leaves a visible mark. Unsend and withdrawal remove the card.
  if (phase === 'progress') return;
  status(phase === 'retracted' ? '' : words, phase ? 'done' : 'trouble', owner);
}
const failed = error => { status(error); return null; };
const run = action => { try { return Promise.resolve(action()).catch(failed); } catch (error) { return Promise.resolve(failed(error)); } };
let healthLight = null, releaseToasts = null, offeredBuild = null;
let personPage = null;
let api, bootstrap, journal, registry, reader, inline, cardReplies, topic, opening = 0, freshness, views, updateState, live = null, attention = null, topicState = null, waitingHost = null;
let updatesLagging = false;
let cardReplyRequest = 0;
let localEffectVersion = 0;
// The open page's outcome and its server-owned reply destination/coordinator.
let here = null;
let readerCoordinatorPainted = null;
let availabilitySerial = 0;
let inlineAvailabilitySerial = 0;
let topicUnavailable = false, listAccessEpoch = 0, conversationMenu = null;
let topicSharedLinks = null;
let desktopTopicBar = null, singleDossier = null, singleDossierStarted = false;
let settings = null, topicTools = null, topicRail, topicNavigation, outcomeRail, outcomeReferences, outcomeScope = null, inlineDiscovery = null, readerShowings = 0, participantsPanel = null, outcomeMembers = null, colors = null;
let outcomePencil = null;
let intentJournal, intentOpening, outcomeCreation, readThrough, cardObserver, middleObserver, marks = null, commitReload = null, pageReads = null;
let pipelineRow = null, pipelineAddFor = null;
// An outcome page's Notebook page shown in place (page-here.mjs), and that outcome.
let pageHere = null, pageHereOutcome = null, linkOwnerScope = null, linkNotice = null;
// The topic page's light, message bar, thumbs-up and go-ahead answers (message-menu.mjs, reactions.mjs).
let menu = null, reactions = null, cardScroll = null, withdrawals = null, removals = null, resolutions = null, questionStates = null;
// Whether the open topic's outcome is reached, as its light last said: its
// messages are kept to read, so none offers Edit (Core refuses one too).
let outcomeReached = false;
// The Reader's edit of one of the person's messages, while it is open (editMessage).
let messageEdit = null;
// What the person does to reply stacks: star, rename, move, join, fold (stack-feed.mjs).
let stackFeed = null, dossierHeads = null, visitNew = null, messageWindows = null;
let arrivalsForFeed = null;
const coldReplyIds = new Set();
const headerArrivalEntries = new WeakSet();
const feedMessages = () => dossierHeads?.messages(views.messages) ?? views.messages;
// A press held down on the page: the repaints that would move the list under it wait for it to end (press-hold.mjs).
const pressHold = new PressHold(document);
const halfShown = new Set(), atMiddle = new Set();
// Only observer-selected current entries, not every retained card.
const seenEntries = new Map();
const coverReadEntries = new Map();
let readingStopped = false;
// Whether what is drawn above the topic page's messages after they paint has
// had its first fill, so no card the page counts as seen moves (noteRead).
let laidOut = false;
const listLoads = new Map();
const candidates = new Map(), mediaURLs = new Set(), readerFileDownloads = new Set();
const review = $('version-review');
let comparison = null, reviewSerial = 0, reviewOpener = null;
// Whether each agent's wakes are getting through, said on its name where it is not.
const wakeLights = new WakeLights({ read: async () => checkedView(await api.view('wakes', {}, { readClass: 'background' }), bootstrap.instance_id),
  painted: () => {
    const words = wakeLights.notice() ?? '', status = $('wakes-status');
    // A visible notice also contains its focusable Close button.
    const previous = status.firstChild?.nodeType === 3 ? status.firstChild.data : status.textContent;
    if (previous !== words) status.textContent = words;
    if (status.hidden !== !words) status.hidden = !words;
    finishPageNotice(status);
  } });
const wakeLight = person => !person.seat_ended && (person.kind === 'agent' || person.kind === undefined) ? wakeLights.words(person.actor_id) : null;
const sourceIdentity = ref => JSON.stringify(ref);
const validate = answer => {
  if (answer?.error) throw Error(answer.error.message);
  if (answer?.instance_id !== bootstrap.instance_id) throw Error('This view belongs to a different instance.');
  return answer;
};
const reviewStatus = message => { $('review-status').textContent = message; $('review-status').hidden = !message; };
const presentationFor = editor => [registry?.current, registry?.inline, ...registry?.cards?.values() ?? []].find(p => p && Object.values(p.editors).includes(editor));
const writingSurface = p => p?.surface === 'card' ? cardReplies.surface(p) : p?.surface === 'inline' ? inline : reader;
// Ordinary autosaves are never choices. Keep recovery controls only
// for work that still needs action, such as an unconfirmed send or file.
const needsRecovery = row => row.availability === 'unreadable' || row.uploadPresent ||
  row.snapshot?.authorityRecovery || row.snapshot?.uploadState?.entries?.length ||
  row.snapshot?.submissions?.some(item => !item.detached && item.status !== 'confirmed') ||
  row.snapshot?.attempts?.some(entry => !entry.detached && !entry.ticket && !entry.receipt);
const differences = editor => reviewDifferences(editor, (candidates.get(editor.key)?.items ?? []).filter(needsRecovery));
const needsReview = editor => differences(editor).length > 0;
const reviewState = editor => {
  const first = differences(editor)[0];
  if (first) return { hidden: false, text: 'Check recovery', title: first.label, warning: first.label };
  // Current writing keeps its own admission guards. Unknown contents are not a version
  // difference, and an empty upload-state object is not a recovery action.
  const unsettled = candidates.get(editor.key)?.items.some(row => row.active !== 0 && !row.superseded_by && (row.availability === 'unreadable' || row.uploadPresent || row.snapshot?.authorityRecovery ||
    row.snapshot?.attempts?.some(attempt => !attempt.detached && !attempt.ticket && !attempt.receipt) ||
    row.snapshot?.submissions?.some(item => !item.detached && ['preparing', 'prepared'].includes(item.status))));
  const retained = !editor.uploadOpaque && Array.isArray(editor.uploadState?.entries) && editor.uploadState.entries.some(entry => entry && (!entry.selected && entry.bytes_ref ||
    Array.isArray(entry.attempts) && entry.attempts.some(attempt => !attempt.detached && !attempt.receipt && attempt.publish_response?.recorded !== true &&
      !(attempt.begin_response?.recorded === true && attempt.begin_response.status === 'rejected'))));
  // A discovery pass alone is not a warning. Preserve the path to an
  // actual unresolved copy or upload even when the current draft is saved.
  const writing = editor.authorityRecovery || (editor.sendConflict ?? editor.conflict) ||
    editor.openingRecovery === 'retry' || editor.cleanupError || unsettled;
  const images = editor.uploadOpaque || editor.imageStorageError || retained ||
    editor.recoveryDiscovery && editor.openingRecovery !== 'checking' && (editor.imageCopiesNext || editor.imageCopies?.size);
  const recovery = writing || images || editor.openingRecovery || editor.recoveryDiscovery;
  const warning = writing ? 'Saved writing needs review' : images ? 'Image recovery needs review' : '';
  return { hidden: !recovery, text: 'Check recovery', title: recovery ? 'Check saved writing and connection recovery' : '', warning };
};
const paintVersionButton = (button, editor) => {
  const state = reviewState(editor); button.hidden = state.hidden; button.textContent = state.text;
};
let discardReview = null;
function endDiscardReview(next = null) {
  $('review-discard-all').hidden = true;
  $('review-discard-all').onclick = null;
  // Retry rebuilds the list, but Undo must stay usable throughout its reads.
  if (next && discardReview === next) return;
  discardReview?.finish();
  discardReview = next;
  $('review-undo').hidden = true;
  $('review-undo-button').onclick = null;
}
function closeReview() {
  endDiscardReview();
  ++reviewSerial; comparison = null; review.close();
  if (reviewOpener?.isConnected) reviewOpener.focus({ preventScroll: true });
}
$('review-close').onclick = closeReview; $('review-keep').onclick = closeReview;
review.addEventListener('cancel', event => { event.preventDefault(); closeReview(); });
closeOnOutsideClick(review, closeReview, window);
// The version review covers the page while open; what it hides is read once it closes.
review.addEventListener('close', () => noteRead());
function beginReview(title, opener, discard = null) {
  endDiscardReview(discard);
  comparison = null; const serial = ++reviewSerial;
  reviewOpener = opener ?? document.activeElement;
  $('review-title').textContent = title; $('review-content').replaceChildren(); reviewStatus('');
  $('review-save').hidden = true; $('review-save').disabled = true;
  $('review-retry').hidden = true; $('review-retry').disabled = false;
  $('review-keep').hidden = false;
  if (!review.open) review.showModal(); $('review-title').focus(); return serial;
}
function version(label, writing, detail = '') {
  const section = node('section'); section.append(node('h3', label));
  if (detail) section.append(node('p', detail, 'muted'));
  section.append(node('pre', writing ?? 'No saved version here')); return section;
}
function savedWritingVersion(candidate, { destination = '' } = {}) {
  const open = candidate.availability === 'open-in-another-tab';
  const place = open ? 'Kept in another tab' : candidate.availability === 'available' ? 'From a closed tab' : 'Kept on this device';
  const writing = candidate.snapshot?.draft?.body ?? (open ? 'Close the other tab, then Retry to review its writing.' : 'Saved writing is unavailable.');
  const section = version(place, writing, candidate.snapshot ? destination : '');
  const saved = candidate.saved_ms;
  if (Number.isSafeInteger(saved) && Number.isFinite(new Date(saved).getTime())) {
    section.firstElementChild.append(' · ', timeNode(saved, document));
  }
  return section;
}

async function showCoverAskRecovery({ opener, field, current: coverCurrent, currentWords, currentFiles, copies, canRecover, recover }) {
  if (!coverCurrent()) return;
  const serial = beginReview('Recover a cover question', opener);
  const current = () => serial === reviewSerial && review.open && coverCurrent();
  const host = $('review-content');
  const showFiles = (section, files) => {
    if (files.length) section.append(node('p', files.join(' · '), 'muted'));
    return section;
  };
  host.append(showFiles(version('Your current writing', currentWords(), 'Ask from the cover'), currentFiles()));
  const retry = $('review-retry');
  retry.hidden = false;
  retry.onclick = () => run(() => showCoverAskRecovery({ opener, field, current: coverCurrent, currentWords, currentFiles, copies, canRecover, recover }));
  async function draw(cursor, previous) {
    try {
      const page = await copies(cursor);
      if (!current()) return;
      previous?.remove();
      for (const candidate of page.items) {
        const section = showFiles(savedWritingVersion(candidate, { destination: 'Ask from the cover' }),
          currentImages(candidate.snapshot ?? {}).map(file => file.file?.name ?? 'Attachment'));
        if (candidate.availability === 'available') {
          const adopt = button('Restore question', async () => {
            if (!current() || !canRecover()) return;
            adopt.disabled = true;
            try {
              await recover(candidate, current);
              if (current()) { closeReview(); field.focus({ preventScroll: true }); }
            } catch (error) { if (current()) reviewStatus(error.message); }
            finally { adopt.disabled = !canRecover(); }
          });
          adopt.disabled = !canRecover();
          section.append(adopt);
        }
        host.append(section);
      }
      if (page.nextCursor) {
        const more = button('More questions', async () => {
          more.disabled = true;
          await draw(page.nextCursor, more);
          more.disabled = false;
        });
        host.append(more);
      } else if (!cursor && !page.items.length) reviewStatus('No saved questions are available.');
    } catch (error) { if (current()) reviewStatus(error.message); }
  }
  await draw(null);
}

function imageSummary(editor, refs = editor.draft.attachments) {
  const names = refs.map(r => r.name ?? editor.uploadState?.entries.find(e => e.ready_descriptor?.media_id === r.id)?.file?.name ?? r.id);
  return names.length ? `${names.length} attachment${names.length === 1 ? '' : 's'}: ${names.join(', ')}` : 'No attachments';
}
function invalidateComparison(editor) {
  if (!comparison || comparison.editor !== editor) return;
  if (comparison.localVersion !== editor.localVersion || comparison.authority !== JSON.stringify(editor.authorityRecovery)) {
    $('review-save').disabled = true;
    reviewStatus('The writing or saved version changed. Review again before choosing.');
    $('review-retry').hidden = false;
    $('review-retry').onclick = () => run(comparison.retry);
  }
}
async function showVersions(editor, opener = $('review-versions'), presentation = presentationFor(editor), owner = null, discard = new DiscardReview(editor)) {
  const writing = owner?.registry ?? registry, redraw = owner?.changed ?? changed;
  const retry = () => showVersions(editor, opener, presentation, owner, discard);
  if (!writing.isCurrent(presentation, editor)) throw Error('Open this writing before checking recovery.');
  const checking = editor.openingRecovery === 'checking';
  if (checking && !editor.authorityRecovery) return;
  const serial = beginReview('Check recovery', opener, discard), session = writing.sessionFor(editor);
  const current = () => serial === reviewSerial && review.open && writing.isCurrent(presentation);
  const action = run => () => { if (current() && writing.isCurrent(presentation, editor)) return run(); };
  const make = (label, run) => button(label, action(run));
  const sheet = discard.draw({ $, make, current, retry: () => run(retry), node });
  const notice = await discard.notice();
  if (!current()) return;
  const protect = (section, check) => {
    section.append(make('Check confirmation', check), node('p', "Can't be cleared until Theseus confirms it.", 'muted'));
  };
  const offerCopy = (section, row) => {
    const key = copyId(row), receipts = discard.answers.get(key) ?? new Map();
    const pending = pendingReplies(row.snapshot, receipts);
    if (pending.length) {
      protect(section, async () => {
        for (const id of pending) {
          const receipt = await writing.api.view('operation', { operation_id: id });
          if (!current()) return;
          receipts.set(id, receipt);
        }
        discard.answers.set(key, receipts);
        if (pendingReplies(row.snapshot, receipts).length) reviewStatus('Confirmation unknown. This copy is kept.');
        else await retry();
      });
      return false;
    }
    sheet.offer(section, key, 'Discard this copy', () => discardCopy(writing, editor, row, receipts, () => {
      const page = candidates.get(editor.key);
      if (page) page.items = page.items.filter(item => copyId(item) !== key);
      redraw(editor);
    }));
    return true;
  };
  const localVersion = editor.localVersion, recovery = structuredClone(editor.authorityRecovery);
  const destination = editor.context.kind === 'note' ? 'Private note · only you' : 'Reply draft';
  // Each opening reads the current remote before choosing the first difference.
  // A failed read leaves it unknown, never displays a stale cached comparison.
  const conflict = editor.conflict;
  let remote = recovery ? (recovery.authority ? recovery.remote : undefined) : undefined;
  if (!recovery && conflict) {
    conflict.remote = undefined;
    try {
      const state = validate(await api.view('editor_state', { source_ref: editor.sourceRef, topic_id: editor.context.topicId }));
      writing.validateState(state, editor.sourceRef, editor.context.topicId);
      if (!current() || editor.conflict !== conflict) return;
      remote = editor.context.kind === 'note' ? state.note : state.draft;
      conflict.remote = remote; redraw(editor);
    } catch (error) { if (current()) reviewStatus(error.message); }
  }
  if (!current()) return;
  // A refused retirement invalidates the old preview. Only the fresh list
  // below may offer another action on the changed copy.
  const first = differences(editor).find(diff => !notice || diff.remote);
  if (first) {
    const section = version(first.label, first.draft?.body ?? null, first.draft ? imageSummary(editor, first.draft.attachments ?? []) : '');
    sheet.track(section);
    if (first.candidate && readableCopy(first.candidate)) offerCopy(section, first.candidate);
    $('review-content').append(section);
  }
  $('review-content').append(version('Your current writing', editor.draft.body, destination));
  if (editor.context.kind === 'reply') {
    $('review-content').append(node('p', imageSummary(editor), 'muted'));
    const uploads = session.uploads;
    if (editor.imageStorageError) $('review-content').append(make('Retry saving image change', async () => { await uploads.transition(() => {}); if (current()) await retry(); }));
    const retained = editor.uploadState?.entries.filter(e => !e.selected || e.owner.kind === 'submission') ?? [];
    if (retained.length) {
      const heading = node('h3', 'Removed images and earlier replies');
      sheet.earlier(heading);
      $('review-content').append(heading);
    }
    for (const entry of retained) {
      const section = node('section');
      section.append(node('p', `${entry.file?.name ?? entry.ready_descriptor?.name ?? 'Attachment'} · ${uploads.status(entry.selection_id)}`));
      sheet.track(section);
      section.dataset.earlier = 'true';
      if (entry.owner.kind === 'submission') {
        const item = editor.submissions.find(item => item.id === entry.owner.id);
        if (!settledReply(item)) {
          protect(section, async () => {
            if (!item) return reviewStatus('Confirmation unknown. This copy is kept.');
            await writing.checkConfirmation(editor, item);
            if (current()) await retry();
          });
          $('review-content').append(section);
          continue;
        }
        if (canClear(uploads, entry)) {
          section.append(node('p', item.status === 'confirmed' ? 'The reply stays sent.' : 'Your writing stays on this device.', 'muted'));
          const key = earlierId(entry);
          sheet.offer(section, key, 'Clear from this list', () => clearEarlierReply(uploads, key));
        } else section.append(node('p', 'Discarding the local file does not remove it from the earlier reply.', 'muted'));
      } else if (entry.attempts.length) section.append(make('Check confirmation', async () => { await uploads.check(entry.selection_id); if (current()) await retry(); }));
      if (entry.bytes_ref && !uploads.running.has(entry.selection_id)) {
        section.append(node('p', 'An upload may still finish. Discard only the retained file on this device; its upload history and earlier reply stay.', 'muted'));
        section.append(make('Discard retained file', async () => { await uploads.discard(entry.selection_id); if (current()) await retry(); }));
      }
      $('review-content').append(section);
    }
  }
  // undefined: not read (say so and offer Retry); null: read, and nothing is
  // saved there. A runtime review records its authority only once it has read
  // both the runtime and the saved version, whether it is then ready or blocked.
  if ((recovery || editor.conflict) && !first?.remote) $('review-content').append(version('Saved private version', remote === undefined ? 'Saved version unavailable. Retry to read it; your writing is kept.' : remote?.body ?? null,
    remote ? `Revision ${remote.revision} · ${destination}` : destination));
  if (recovery) {
    reviewStatus(recovery.message);
    $('review-retry').hidden = false;
    $('review-retry').onclick = () => run(action(async () => { await session.retryAuthority(); if (current()) await retry(); }));
    $('review-save').hidden = false;
    $('review-save').disabled = recovery.phase !== 'ready' || localVersion !== editor.localVersion;
    $('review-save').onclick = () => run(action(async () => {
      $('review-save').disabled = true;
      try {
        const result = await session.resumePrivate(recovery, localVersion);
        if (current() && result?.status === 'committed') closeReview();
      } catch (error) { if (current()) { reviewStatus(error.message); $('review-retry').hidden = false; } }
    }));
  } else if (editor.conflict) reviewStatus(remote === undefined ? 'The saved version could not be read. Your writing is kept.' : 'Your writing is kept on this device.');
  comparison = { editor, presentation, localVersion, retry, authority: JSON.stringify(editor.authorityRecovery) };
  const list = node('div'); $('review-content').append(list);
  // A page the registry applied is drawn even when settling its image copies
  // then fails; the failure is reported after it, and `more` (the button that
  // asked for it) is spent once the page is applied.
  const appendCandidates = async (cursor, more) => {
    let page = null, failure = null;
    try { await writing.recoveryCandidates(editor, { cursor, limit: 10 }, (shown, continued) => { page = shown; if (current()) listCandidates(editor, shown, continued, redraw); }); }
    catch (error) { if (!page) throw error; failure = error; }
    if (!current()) return;
    more?.remove();
    for (const candidate of page.items.filter(needsRecovery)) {
      const section = savedWritingVersion(candidate, { destination });
      sheet.track(section);
      if (readableCopy(candidate)) {
        const adopt = make('Resume interrupted work', async () => {
          adopt.disabled = true;
          try { await writing.adoptCandidate(editor, candidate, presentation); if (current()) { closeReview(); (owner?.surface ?? writingSurface(presentation)).field.focus({ preventScroll: true }); } }
          catch (error) { if (current()) reviewStatus(error.message); }
          finally { if (adopt.isConnected) adopt.disabled = false; }
        });
        adopt.disabled = editor.localVersion > 0 || session.attempts.length > 0 || uploadWork(editor);
        section.append(adopt);
        if (!offerCopy(section, candidate)) { list.append(section); continue; }
        if (adopt.disabled) section.append(node('p', 'Your current writing is newer. Discard this copy, or clear the field to resume it.', 'muted'));
        if (candidate.snapshot.uploadState?.entries?.some(e => e.selected && e.owner.kind === 'cycle'))
          section.append(node('p', 'This version includes saved image selections. Recover it to check or remove them before sending.', 'muted'));
        if (refusedCopyAtDraft(candidate, editor.recoveryServerDraft)) {
          for (const item of candidate.snapshot.submissions.filter(item => refusedAtDraft(item, editor.recoveryServerDraft))) {
            section.append(node('p', 'Earlier reply was not prepared. Keeping current writing leaves this earlier reply saved here.', 'muted'), node('pre', item.snapshot.body));
          }
          section.append(make('Keep current writing', async () => {
            const kept = await writing.keepCurrentWriting(editor, candidate);
            const known = candidates.get(editor.key);
            if (known) known.items = known.items.map(row => row.id === kept.id ? kept : row);
            if (current()) { reviewStatus('Current writing kept. The earlier reply remains saved and will not be sent.'); redraw(editor); }
          }));
        }
        if (candidate.snapshot.format === 2 && candidate.snapshot.uploadState.entries.some(e => e.selected && e.owner.kind === 'cycle')) {
          section.append(make('Remove saved image selections', async () => { await writing.changeCandidateImages(editor, candidate, { kind: 'remove' }); if (current()) await retry(); }));
        }
        for (const e of candidate.snapshot.uploadState?.entries ?? []) if (!e.selected || e.owner.kind === 'submission') {
          const label = node('p', e.file?.name ?? e.ready_descriptor?.name ?? 'Earlier image'); section.append(label);
          const a = e.attempts[e.choice];
          if (a) section.append(make('Check image confirmation', async () => {
            const r = await api.view('operation', { operation_id: a.publish_operation_id });
            if (r?.instance_id !== editor.context.instanceId || r.operation_id !== a.publish_operation_id ||
                r.recorded === true && r.kind !== 'media.publish') throw Error('Image confirmation identity does not match.');
            if (current()) label.textContent = `${e.file?.name ?? 'Earlier image'} · ${r.recorded === true ? r.status : 'Confirmation unknown'}`;
          }));
          if (e.bytes_ref) section.append(make('Discard retained file', async () => {
            await writing.changeCandidateImages(editor, candidate, { kind: 'discard', selectionId: e.selection_id });
            if (current()) await retry();
          }));
        }
      } else if (candidate.availability !== 'open-in-another-tab') {
        section.append(node('p', 'This saved copy cannot be interpreted. It will remain on this device.', 'muted'));
        section.append(make('Continue without this copy', async () => { await writing.waiveUnreadable(editor, candidate); reviewStatus('This copy is kept. The choice applies only to this writing cycle and this exact saved version.'); }));
      }
      list.append(section);
    }
    if (page.nextCursor) {
      const next = make('More recovery actions', async () => {
        next.disabled = true;
        try { await appendCandidates(page.nextCursor, next); }
        catch (error) { if (current()) { reviewStatus(error.message); $('review-retry').hidden = false; } }
        finally { if (next.isConnected) next.disabled = false; }
      });
      list.append(next);
    }
    sheet.page(Boolean(page.nextCursor));
    if (failure) throw failure;
  };
  // Authority review can open while the startup scan still owns pagination.
  if (!checking) {
    try { await appendCandidates(null); } catch (error) { if (current()) reviewStatus(error.message); }
  }
  if (!current()) return;
  if (notice) reviewStatus(notice);
  sheet.ready(Boolean(recovery || editor.conflict || editor.imageStorageError || checking || !$('review-status').hidden));
  if (!recovery) {
    $('review-retry').hidden = false; $('review-retry').onclick = () => run(retry);
  }
}

async function showCorrection(editor, item, opener, presentation = presentationFor(editor), owner = null) {
  const writing = owner?.registry ?? registry;
  if (!writing.isCurrent(presentation, editor)) {
    if (owner) throw Error('Open this Wiki discussion before preparing again.');
    if (editor.context.sourceRef.kind === 'topic') throw Error('Return to the new message composer before preparing again.');
    if (review.open) closeReview();
    await openSource(editor.context.sourceRef, opener); presentation = registry.current;
    if (!writing.isCurrent(presentation, editor)) throw Error('This writing changed. Review it again.');
  }
  const serial = beginReview('Review this reply before preparing again', opener), localVersion = editor.localVersion;
  const current = () => serial === reviewSerial && review.open && writing.isCurrent(presentation, editor);
  $('review-content').append(version('Earlier reply', item.snapshot.body, `To ${item.topicId} · Addressed to ${(item.snapshot.addressees ?? []).map(displayActor).join(', ') || 'the topic'} · ${imageSummary(editor, item.snapshot.attachments)}`), version('Your current writing', editor.draft.body, imageSummary(editor)));
  const state = validate(await api.view('editor_state', { source_ref: item.sourceRef, topic_id: item.topicId }));
  if (!current()) return;
  writing.validateState(state, item.sourceRef, item.topicId);
  $('review-content').append(version('Saved private version', state.draft?.body ?? null));
  const label = node('label'), acknowledgement = node('input'); acknowledgement.type = 'checkbox';
  label.append(acknowledgement, document.createTextNode(' ' + PRIOR_PUBLICATION_NOTICE)); $('review-content').append(label);
  const stillReviewing = () => current() && acknowledgement.checked && localVersion === editor.localVersion;
  let preparing = false;
  const updatePrepare = () => { prepare.disabled = preparing || !stillReviewing(); };
  const prepare = button('Prepare this reply again', async () => {
    if (!stillReviewing() || preparing) return;
    preparing = true;
    updatePrepare();
    try {
      const archive = owner ? undefined : await checkReplyTarget(editor, presentation, null, item, stillReviewing);
      if (archive === null || !stillReviewing()) return;
      await writing.sessionFor(editor).correctPreparation(item, state.draft, localVersion,
        { stay: true, presentation, acknowledgePossiblePriorPublication: true,
          replyArchiveConfirmed: archive, stillReviewing });
      if (current()) closeReview();
    } catch (error) { if (current()) reviewStatus(lineText(error)); }
    finally { preparing = false; updatePrepare(); }
  });
  updatePrepare(); acknowledgement.onchange = updatePrepare;
  $('review-content').append(prepare);
}

const restoredSendViews = new WeakSet();
const sendWindows = new WeakMap();
const settledPageSends = new WeakSet();
const releasedWritingRooms = new Map();
let writingPlace = null;

function pendingSendCard(id) {
  const card = pendingSendOf($('messages'), id);
  return card?.isConnected ? card : null;
}

function clearWritingPlace(afterPress = false) {
  if (!writingPlace) return;
  const place = writingPlace;
  writingPlace = null;
  if (place.keyboard?.frame) cancelAnimationFrame(place.keyboard.frame);
  const release = () => {
    if (writingPlace?.room === place.room) return;
    releasedWritingRooms.set(place.room, place);
    trimWritingRooms();
  };
  // The press still has to reach its control at the old coordinates.
  if (afterPress && pressHold.down) void pressHold.over().then(release);
  else release();
}

function pageSendPlaced({ body, item }) {
  if (body || item?.status !== 'confirmed' || item.detached) return false;
  // A later live paint can place the receipt if the foreground read failed.
  return settledPageSends.has(item) || (!registry.placingSubmissions.has(item) &&
    drawnSubmitted(item.receipt.result.message_id) && !pendingSendCard(item.id));
}

function trimWritingRooms(retiring = false) {
  for (const [room, place] of releasedWritingRooms) {
    const { port, startRoom, endRoom } = place;
    const discard = retiring || !room.isConnected;
    if (!discard && pageSendPlaced(place)) {
      if (pressHold.down) {
        if (!place.releaseQueued) {
          place.releaseQueued = true;
          void pressHold.over().then(() => {
            place.releaseQueued = false;
            if (releasedWritingRooms.get(room) === place) trimWritingRooms();
          });
        }
        continue;
      }
      releasedWritingRooms.delete(room);
      if (!startRoom && !endRoom) continue;
      // Measure the real shift, including the list gap beside its spacer.
      const anchor = startRoom && [...room.children].find(node => node.getClientRects().length);
      const before = anchor && anchor.getBoundingClientRect().top;
      setWritingRoom(room, 'start', 0);
      setWritingRoom(room, 'end', 0);
      if (anchor) port.scrollBy({ top: anchor.getBoundingClientRect().top - before, behavior: 'instant' });
      if (place.current()) rememberListAnchor(true);
      continue;
    }
    const offset = port.scrollTop;
    const start = discard ? startRoom : Math.min(startRoom, Math.floor(offset));
    const endOutside = port.scrollHeight - port.clientHeight - offset >= endRoom;
    const end = discard || endOutside ? endRoom : 0;
    place.startRoom -= Math.max(0, start);
    place.endRoom -= Math.max(0, end);
    if (start > 0 || discard) setWritingRoom(room, 'start', place.startRoom);
    if (end > 0 || discard) setWritingRoom(room, 'end', place.endRoom);
    // A window can already anchor when the room above it shrinks.
    if (!discard && start > 0) port.scrollTo({ top: offset - start, behavior: 'instant' });
    if (!place.startRoom && !place.endRoom) releasedWritingRooms.delete(room);
  }
}

function setWritingRoom(room, edge, pixels) {
  const name = '--sent-room-' + edge;
  if (pixels) room.style.setProperty(name, pixels + 'px');
  else room.style.removeProperty(name);
}

function takeWritingPlace(place, identity) {
  clearWritingPlace();
  releasedWritingRooms.delete(place.room);
  const { port, room } = place;
  writingPlace = { ...place, ...identity,
    startRoom: parseFloat(room.style.getPropertyValue('--sent-room-start')) || 0,
    endRoom: parseFloat(room.style.getPropertyValue('--sent-room-end')) || 0,
    scrollTop: port.scrollTop, scrollEnd: port.scrollHeight - port.clientHeight };
}

function captureWritingPlace(box) {
  if (!box?.getClientRects().length) return null;
  const panel = box.closest('.message-window');
  const body = panel?.querySelector('.message-window-body');
  const port = body ?? document.scrollingElement;
  const room = body ?? $('messages');
  const top = box.getBoundingClientRect().top - (body?.getBoundingClientRect().top ?? 0);
  const keyboard = body ? null : reducedWritingViewport(window, port.clientHeight);
  const gesture = readingGesture, access = listAccessEpoch, source = views;
  return { body, port, room, top, keyboard, current: () => room.isConnected && !room.hidden && !retired &&
    !topicUnavailable && !registry.disposed && !authorityReviewPending() &&
    source === views && access === listAccessEpoch && gesture === readingGesture };
}

function activeWritingPlace() {
  if (writingPlace && (!writingPlace.current() || writingPlace.item?.detached || writingPlace.item?.status === 'refused'))
    clearWritingPlace();
  return writingPlace;
}

function writtenMessageId(place = activeWritingPlace()) {
  return place?.item?.status === 'confirmed' ? place.item.receipt?.result?.message_id : null;
}

function windowWritingPosition(body, target) {
  const box = target.getBoundingClientRect();
  return { target, top: box.top - body.getBoundingClientRect().top + body.scrollTop, height: box.height };
}

function settleWritingPlace() {
  if (anchorDepth) return;
  // An outer list paint can consume the observer records for a receipt.
  const released = releasedWritingRooms.get($('messages'));
  if (released && pageSendPlaced(released)) trimWritingRooms();
  const place = activeWritingPlace();
  if (!place) return;
  if (pageSendPlaced(place)) {
    clearWritingPlace(true);
    return;
  }
  if (place.body) {
    writingPlaceScrolled(place.port);
    if (writingPlace !== place) return;
  }
  const id = writtenMessageId(place);
  const entry = id && messageEntries.get(id);
  const card = entry && cardIn(entry);
  const stack = entry?.closest('.reply-stack');
  const question = stack?.querySelector(':scope > .stack-pending-question');
  const targets = [question?.dataset.pendingQuestion === id ? question : null, card, entry, pendingSendCard(place.item?.id)];
  const target = targets.find(node => node && place.room.contains(node) && node.getBoundingClientRect().height > 0);
  if (!target) return;
  const { port, room, body } = place;
  const delta = () => target.getBoundingClientRect().top - (body?.getBoundingClientRect().top ?? 0) - place.top;
  const wanted = port.scrollTop + delta();
  const start = Math.max(0, -wanted);
  const end = Math.max(0, wanted - (port.scrollHeight - port.clientHeight));
  if (start > 1) setWritingRoom(room, 'start', place.startRoom += Math.ceil(start));
  else if (end > 1) setWritingRoom(room, 'end', place.endRoom += Math.ceil(end));
  const moved = delta();
  if (Math.abs(moved) > 1) port.scrollBy({ top: moved, behavior: 'instant' });
  place.scrollTop = port.scrollTop;
  place.scrollEnd = port.scrollHeight - port.clientHeight;
  if (body) place.windowPosition = windowWritingPosition(body, target);
}

function writingViewportResized() {
  const place = activeWritingPlace();
  const keyboard = place?.keyboard;
  if (!keyboard) return false;
  const viewport = window.visualViewport;
  if (viewport.scale !== 1 || viewport.width !== keyboard.width) return false;
  // Safari can scroll the page as the keyboard gives the visual viewport
  // back its height. The page scroll and visual resize can arrive in either order.
  if (viewport.height > keyboard.height) {
    keyboard.height = viewport.height;
    if (!keyboard.frame) keyboard.frame = requestAnimationFrame(() => {
      keyboard.frame = 0;
      if (writingPlace !== place) return;
      if (keyboard.height >= place.port.clientHeight) place.keyboard = null;
      settleWritingPlace();
    });
  }
  return Boolean(keyboard.frame);
}

function writingPlaceScrolled(target) {
  const place = activeWritingPlace();
  if (!place || (target && (place.body ? target !== place.port : target !== document && target !== window))) return;
  const { port, scrollTop, scrollEnd } = place;
  if (Math.abs(port.scrollTop - scrollTop) <= 1) return;
  if (writingViewportResized()) return;
  const nowEnd = port.scrollHeight - port.clientHeight;
  // A layout can clamp the old scroll offset before its own painter settles.
  // Other changes belong to scrolling, even when no input reached the page.
  const clamped = scrollTop > nowEnd && nowEnd < scrollEnd && Math.abs(port.scrollTop - nowEnd) <= 1;
  if (clamped) return;
  const before = place.windowPosition;
  if (before) {
    // A mutation can move both the card and the browser's window anchor.
    // An independent scroll changes the viewport, with the card still at
    // the same position in the window's content.
    if (!place.body.contains(before.target)) return;
    const after = windowWritingPosition(place.body, before.target);
    if (Math.abs(after.top - before.top) > 1 || Math.abs(after.height - before.height) > 1) return;
  }
  clearWritingPlace();
}

function restorePendingSendPlace(card, top) {
  // A send keeps its place within the natural scroll range. Manufacturing
  // range here leaves padding that the next generic hold captures and renews.
  // Release room from the inner list paint before measuring the settled card.
  roomy?.(); roomy = null;
  const destination = desktopTopicBar?.visible ? Math.max(top, feedViewportTop()) : top;
  const moved = card.getBoundingClientRect().top - destination;
  if (moved) window.scrollBy({ top: moved, behavior: 'instant' });
}
function pendingSendTarget(ref) {
  if (ref?.kind !== 'message') return null;
  const list = $('messages'), state = stackState(list);
  const stack = stackFeed?.stackFor(ref.id);
  const section = stack && state.sections.get(stack.id);
  // stackFor includes folded/earlier/source heads absent from messageEntries.
  return section?.isConnected ? section.querySelector(':scope > .stack-replies') : null;
}
function drawnSubmitted(id) {
  const entry = messageEntries.get(id);
  if (!entry?.isConnected) return false;
  const question = entry.closest?.('.reply-stack')?.querySelector(':scope > .stack-pending-question');
  if (question?.dataset.pendingQuestion === id) return true;
  return !entry.hidden && !Object.hasOwn(entry.dataset ?? {}, 'exchangePlaceholder') &&
    (drawn($('messages'), id) || Boolean(entry.closest?.('.message-window-body')));
}
function focusPendingSend(item, current = () => true, fallback = null) {
  if (!current()) return;
  const canonical = item.status === 'confirmed' && messageEntries.get(item.receipt?.result?.message_id);
  const pending = pendingSendCard(item.id);
  const card = pending ?? (canonical && !canonical.hidden ? cardIn(canonical) : null);
  const target = card?.getClientRects().length ? card : fallback?.getClientRects().length ? fallback
    : document.activeElement === document.body ? $('main') : null;
  const active = document.activeElement;
  if (target?.isConnected && !(target.contains(active) && active?.getClientRects().length)) target.focus({ preventScroll: true });
}
function keepPendingReplySource(item) {
  return stackFeed?.keepClosedReplySource(pendingSendReplyTo(item));
}
async function handoffReaderSend(p, editor, item, current, owns) {
  const access = listAccessEpoch, destination = topic;
  const available = () => !retired && !registry.disposed && !topicUnavailable && !authorityReviewPending() &&
    topic === destination && listAccessEpoch === access && !item.detached && !editor.unavailable && !editor.conflict && !editor.authorityRecovery &&
    item.authority?.authority_id === registry.runtime.current.authority_id && item.authority?.authority_epoch === registry.runtime.current.authority_epoch;
  if (!current() || !available() || !pendingSendCard(item.id)?.getClientRects().length) return false;
  const feed = stackFeed, keptSource = keepPendingReplySource(item);
  // close keeps both registered editors locally; its predicate fences input
  // and Reader state that could change during that keep. No command is awaited.
  const finish = cardReplies?.trackReaderHandoff(p, editor, item);
  let handed = false;
  try { handed = await registry.close(p, { current: () => owns() && available() }); }
  finally { finish?.(handed); }
  if (!handed) return false;
  if (keptSource && feed === stackFeed && available()) feed.arrange();
  if (!registry.current && !registry.pendingOpen && available() && owns(false)) focusPendingSend(item);
  return true;
}
function refusalWords(item, error) {
  return sendFailureReason(error, {
    body: item.snapshot?.body,
    topicName: knownTopicName,
    actorName: id => {
      const name = displayActor(id);
      return name === 'Someone' ? id : name;
    },
  });
}
function paintSubmittedWriting() {
  if (!registry || !views || !topic) return;
  const editors = [...registry.sessions.values()].map(session => session.editor);
  const sourceViews = views, access = listAccessEpoch, destination = topic;
  const current = () => !retired && !registry.disposed && !topicUnavailable && !authorityReviewPending() &&
    views === sourceViews && listAccessEpoch === access && topic === destination;
  if (current()) for (const editor of editors) for (const item of editor.submissions ?? []) {
    const id = item.status === 'confirmed' ? item.receipt?.result?.message_id : null;
    const canonical = id && messageEntries.get(id), message = id && views.messages.get(id);
    if (message && drawnSubmitted(id) && pendingSendCard(item.id)) keepListAnchor(
      () => reconcilePlacedSend($('messages'), editors, message, canonical, { topicId: topic.id, authority: registry.runtime.current, current }),
      null, { incoming: true });
  }
  keepPendingSendPlace($('messages'), () => paintPendingSends($('messages'), editors, {
    topicId: topic.id,
    current: () => !retired && !registry.disposed && !topicUnavailable && !authorityReviewPending(),
    visual: (editor, item) => pendingSendVisual(editor, item, { authorKind: bootstrap.actor_kind,
      parent: pendingSendReplyTo(item) ? feedMessages().get(pendingSendReplyTo(item)) : null,
      pictureSize: attachment => registry.sessionFor(editor).uploads.previewSubmissionSize?.(item, attachment) }),
    nameOf: displayActor, displayRules: displayRules(), editableCode: item => mayEdit(item, editRights()), end: $('new-message-sheet'),
    readImage: (editor, item, attachment) => registry.sessionFor(editor).uploads.previewSubmission(item, attachment),
    pictureLayout: (paint, act, options) => keepListAnchor(paint, act, options),
    underway: (editor, item) => registry.sessionFor(editor).underWay(item.id),
    errorOf: (editor, item) => item.status === 'refused' || item.blocked?.code === 'REVISION_CONFLICT'
      ? registry.pendingError(editor, item) : null,
    failureReason: refusalWords,
    checking: (editor, item) => registry.placingSubmissions?.has(item) || registry.checkingConfirmation?.(editor, item),
    target: pendingSendTarget,
    windowTarget: item => sendWindows.get(item),
    placed: drawnSubmitted,
    check: (editor, item) => run(async () => {
      if (item.status === 'confirmed') { await landOnMessage(item.receipt.result.message_id); paintSubmittedWriting(); }
    }),
    restored: (editor, item, card) => {
      if (restoredSendViews.has(item) || editor.restoredVersion !== editor.localVersion ||
          !(document.activeElement === card || card.contains(document.activeElement))) return;
      restoredSendViews.add(item);
      if (inline?.editor === editor && registry.isCurrent(inline.presentation, editor)) {
        inline.drawEditor(); inline.pop();
      } else if (item.sourceRef?.kind === 'message') {
        const source = messageEntries.get(item.sourceRef.id);
        if (source) cardReplies?.open(item.sourceRef.id, source).catch(error => status(error));
      }
    },
  }), { current, restore: (card, top) => {
    if (!anchorDepth) restorePendingSendPlace(card, top);
  } });
  if (current()) for (const editor of editors) for (const item of editor.submissions ?? []) {
    if (pendingSendCard(item.id)?.isConnected) timingCall(registry.sessionFor?.(editor)?.timingFor?.(item), 'endpoint', 'send_pending_dom');
  }
  settleWritingPlace();
}
const submittedPlacements = new Map();
const FOLD_DOSSIER_AFTER_SEND = true;
const dossierSends = new WeakMap();

// Keep a new post tied to the selection at Send. Ordinary input and a
// repaint of this topic do not choose a different dossier.
function captureCenterPost(topicId, current = () => true) {
  const workflow = stackFeed?.singleDossierWorkflow;
  if (!workflow?.view.enabled || workflow.topic !== topicId) return;
  const post = workflow.capturePostSelection(), access = listAccessEpoch, generation = registry.generation;
  const still = () => current() && workflow === stackFeed?.singleDossierWorkflow && workflow.view.enabled &&
    access === listAccessEpoch && generation === registry.generation && canReadOpenDossiers();
  return async id => {
    if (!id || !post.current() || !still()) return false;
    const open = () => {
      const opening = workflow.view.open(id, { restore: false, fromPost: true, still });
      // open starts its own navigation synchronously, even for a cold root.
      post.current = workflow.sameSelection();
      return opening;
    };
    // A newer live view can make a dossier page stale during its read.
    try { if (await open()) return true; }
    catch (error) { if (error.code !== 'RESOURCE_NOT_CURRENT') throw error; }
    return post.current() && still() && open();
  };
}

function captureDossierSend(card, field) {
  if (bootstrap.actor_kind !== 'human') return;
  const place = captureWritingPlace(field?.closest('.field-box') ?? field);
  const feed = stackFeed, root = FOLD_DOSSIER_AFTER_SEND && card && feed?.dossierToFoldAfterSend(card);
  return item => {
    if (!place?.current()) return;
    takeWritingPlace(place, { item });
    if (place.body) {
      sendWindows.set(item, place.body);
      paintSubmittedWriting();
    } else settleWritingPlace();
    const fold = (id, current) => {
      if (!root || !current() || feed !== stackFeed || !place.current() || registry.current || registry.pendingOpen) return;
      const active = document.activeElement;
      if (active !== document.body && !card.contains(active) && !pendingSendCard(item.id)?.contains(active) &&
          !messageEntries.get(id)?.contains(active)) return;
      feed.foldAfterSend(id, root, settleWritingPlace);
    };
    dossierSends.set(item, (id, current) => {
      fold(id, current);
      if (place.body) return;
      // Once the receipt and any fold are drawn, only the page's natural
      // scroll range should hold the sent message in place.
      settledPageSends.add(item);
      if (writingPlace?.item === item) clearWritingPlace(true);
      else if (releasedWritingRooms.get(place.room)?.item === item) trimWritingRooms();
    });
  };
}

function placeSubmittedWriting(editor, item) {
  if (!item.presentPending || item.detached || item.status !== 'confirmed' || item.topicId !== topic?.id) return Promise.resolve(false);
  if (submittedPlacements.has(item.id)) return submittedPlacements.get(item.id);
  const timing = registry.sessionFor?.(editor)?.timingFor?.(item);
  const currentTopic = topic, access = listAccessEpoch, generation = registry.generation;
  const current = () => topic === currentTopic && access === listAccessEpoch && generation === registry.generation &&
    !retired && !registry.disposed && !topicUnavailable && !authorityReviewPending();
  registry.placingSubmissions.add(item);
  const task = (async () => {
    const id = item.receipt.result.message_id;
    if (!current()) return false;
    // The dossier read admits the confirmed root even if it is outside the
    // resident message window. A superseded opening uses normal placement.
    const openCenter = dossierSends.get(item)?.openCenter;
    if (openCenter) {
      dossierSends.delete(item);
      try { await openCenter(id); }
      catch (error) {
        // A failed dossier read still leaves the normal send receipt usable.
        if (current()) status(error);
      }
      if (!current()) return false;
    }
    const regroup = () => {
      const kept = stackFeed?.keepClosedReplyReceipt(pendingSendReplyTo(item), views.messages.get(id));
      const grouped = item.sourceRef?.kind === 'message' && regroupDossierAfterReply($('messages'), item.sourceRef.id);
      return kept || grouped;
    };
    if (!views.messages.has(id)) {
      const placement = await foregroundRead(registry.cleanup, async options => {
        let seq = item.receipt.result.seq;
        if (!Number.isSafeInteger(seq) || seq < 1) {
          const source = checkedView(await api.view('source', { kind: 'message', id }, { ...options, timing }), bootstrap.instance_id);
          if (!current() || source.source_ref?.id !== id || source.topic_id !== item.topicId) return null;
          seq = source.seq;
        }
        if (!Number.isSafeInteger(seq) || seq < 1) throw Error('The sent message could not be placed. Show the sent reply to try again.');
        const cursor = seq + 1;
        const page = checkedView(await api.view('topic_messages', { topic_id: item.topicId, audience: 'all', direction: 'before', cursor, limit: 30 }, { ...options, timing }), bootstrap.instance_id);
        return { page, cursor };
      }, current);
      if (!placement || !current()) return false;
      if (!views.messagesPage(placement.page, { anchored: true, cursor: placement.cursor, draw: false })) return false;
      if (views.messages.has(id)) regroup();
      views.paintMessages();
    } else if (regroup() || writingPlace?.item === item && !drawnSubmitted(id)) {
      keepListAnchor(() => stackFeed?.arrange());
    }
    if (current()) {
      if (stackFeed?.state.sentRows.size && messageEntries.get(id)?.isConnected)
        keepListAnchor(() => stackFeed.replaceDossierReceipt(id), null, { incoming: true });
      paintSubmittedWriting();
      if (drawnSubmitted(id)) {
        const fold = dossierSends.get(item);
        dossierSends.delete(item);
        if (typeof fold === 'function') fold(id, current);
        timingCall(timing, 'endpoint', 'send_canonical_dom');
        return true;
      }
    }
    return false;
  })().catch(() => false);
  submittedPlacements.set(item.id, task);
  task.then(placed => {
    if (submittedPlacements.get(item.id) === task) submittedPlacements.delete(item.id);
    registry.placingSubmissions.delete(item);
    if (!placed && current() && (pendingSendCard(item.id) || dossierSends.has(item))) paintSubmittedWriting();
  });
  return task;
}
const checkedReplacedReplies = new WeakSet();
function changed(editor) {
  paintSubmittedWriting();
  if (registry.sessions.get(editor.key)?.editor !== editor) return;
  if (reader?.sessions && Object.values(reader.sessions).includes(editor)) {
    reader.paintStatus();
    paintVersionButton($('review-versions'), reader.editor);
  }
  if (inline?.editor === editor) {
    inline.paintStatus();
    const mounted = inline.agentDay;
    if (mounted?.editor !== editor || !inline.agentDayDraftFits(editor, mounted.id)) topicAgents?.day?.paintComposer();
  }
  else inline?.dossier?.paintReply();
  cardReplies?.paint(editor);
  invalidateComparison(editor);
  // The hosted Conversation reply can belong to a different topic than this page.
  if (editor.context.topicId !== topic?.id) return;
  const session = registry.sessionFor(editor);
  const saved = session.sharedSaveDue && !editor.dirty && !session.unsettledSave();
  if (freshness && (editor.visibleReply || saved) && !session.sends.size) {
    const replaced = editor.submissions.find(item => !checkedReplacedReplies.has(item) &&
      item.receipt?.error?.code === 'REPLY_ALREADY_PREPARED');
    const settled = session.sharedRefreshDue && session.sharedReplyFence();
    if (replaced || settled || saved) {
      session.sharedSaveDue = false;
      if (replaced) checkedReplacedReplies.add(replaced);
      session.sharedRefreshDue = false;
      const key = editor.sourceRef.kind === 'topic' ? 'dossier_draft' :
        editor.sourceRef.kind === 'message' ? `yours:${editor.sourceRef.id}` : 'reader_writing';
      freshness.invalidate(key, 0, true); freshness.request();
    }
  }
  const version = registry.localTopicVersion(editor);
  if (version > localEffectVersion) {
    releaseTopArrivals();
    localEffectVersion = version;
    // Core can fold the answered message in the same transaction as the reply.
    if (editor.context.kind === 'reply' && (editor.context.sourceRef.kind === 'message' ||
        editor.submissions.some(item => item.receipt?.result?.topic?.version === version && item.snapshot?.reply_to)))
      freshness?.invalidate('acts', 0, true);
    freshness?.invalidate('topic', version); freshness?.request();
  }
}
// What the person sees is read: while the page is visible and has focus, and
// no modal other than the Reader covers it, the message the Reader shows (an
// open, which the New line counts as an act: TopicViews.opened), or else the
// message cards on screen (which hold the New line from the moment they are
// seen: TopicViews.sighted). A card is on screen only once everything drawn
// above the messages after they paint has had its first fill (laidOut, set in
// initialize, which names them), and only while it is on screen as the page
// reports, measured then. The ranges reported come from seenRanges, so each
// holds only messages on screen: any loaded message between two seen ones that
// is not itself on screen (a reply folded in its stack, a card a stack moved
// away) ends one range and starts the next, and a range never spans a gap
// between runs. Only another actor's message can settle a delivery, so the
// person's own are never reported.
function readingAllowed() {
  return !readingStopped && !retired && !registry?.disposed && !unreadLandingBusy && !$('main').inert && readThrough && topic && !topicUnavailable &&
    !$('messages').hidden && !$('messages').inert && !authorityReviewPending() && !review.open && !$('for-you-sheet')?.open &&
    document.visibilityState === 'visible' && document.hasFocus();
}
function floatingReadingPanels(windows = messageWindows?.hasWindows ? messageWindows : null) {
  if (windows) return windows.readingPanels();
  if (topic?.kind !== 'conversation') return null;
  const panel = $('message-windows')?.querySelector('.for-you-window:not([hidden])');
  return panel ? [{ panel, order: Number(panel.style.zIndex), box: panel.getBoundingClientRect() }] : null;
}
function noteRead() {
  if (stackFeed?.singleDossierWorkflow?.defer('reading', noteRead)) return;
  if (!readingAllowed()) { sightNewArrivals(); return; }
  readThrough.pinsShown?.();
  const source = registry.current?.source;
  const reportVisibleReading = (from, through, visible, unloaded = null) => {
    const sourceViews = views;
    const captured = sourceViews.dossierPaging ? sourceViews.dossierReading(from, through, visible, unloaded) : null;
    const exact = new Map();
    for (const id of visible) {
      const item = sourceViews.messages.get(id);
      if (item && from <= item.seq && item.seq <= through) exact.set(item.seq, { id, revision: revisionOf(item) });
    }
    if (unloaded) exact.set(from, unloaded);
    const report = readThrough.seen(topic.id, from, through, captured?.reopened ?? [], exact);
    if (captured?.revisions.size) {
      const epoch = listAccessEpoch;
      report.then(receipt => {
        if (views !== sourceViews || epoch !== listAccessEpoch || retired || registry?.disposed || topicUnavailable) return;
        const ids = sourceViews.confirmDossierReading(captured, receipt);
        if (ids.length) {
          feedOf().updateReading(ids);
          messageWindows?.paintReading();
        }
      });
    }
    return report;
  };
  if (source) {
    sightNewArrivals();
    if (registry.current.sourceUnavailable || source.source_ref.kind !== 'message' || source.topic_id !== topic.id) return;
    views.opened(source.seq);
    const { id } = source.source_ref, revision = revisionOf(source);
    const item = views.messages.get(id);
    if (item && revisionOf(item) !== revision) return;
    // The Reader's read port can confirm a source outside the Record window.
    const readThrough = { seen: (_topicId, from, through) =>
      reportVisibleReading(from, through, [id], item ? null : { id, revision }) };
    if (source.author !== bootstrap.actor) { readThrough.seen(topic.id, source.seq, source.seq); openedHere(source.source_ref.id); }
    return;
  }
  if (!laidOut || $('messages').dataset?.openingLink) { sightNewArrivals(); return; }
  const shown = new Set(), arrivals = new Set();
  const windows = messageWindows?.hasWindows ? messageWindows : null;
  const panels = floatingReadingPanels(windows);
  const feedTop = readingFeedTop();
  const visible = windows ? [...seenEntries.values(), ...windows.readingEntries()] : seenEntries.values();
  for (const entry of visible) {
    const seq = Number(entry.dataset.seq), id = entry.dataset.id, item = views.messages.get(id);
    if (!entry.isConnected || messageEntries.get(id) !== entry) { forgetReadEntry(entry); continue; }
    if (item?.topic_id !== topic.id || item.seq !== seq || entry.dataset.stackContext === 'true') continue;
    if ((entry.dataset.floatingEntry !== undefined || halfShown.has(seq) || atMiddle.has(seq)) && onScreen(entry, panels, feedTop)) {
      const card = cardIn(entry);
      const revision = card !== entry && card.hidden ? foldedWordsRevision(entry)
        : drawnRevision(card.querySelector(':scope > .message-preview'));
      if (revision !== revisionOf(item)) continue;
      shown.add(seq);
      if (item.author_id !== bootstrap.actor) arrivals.add(id);
    }
  }
  if (views.dossierPaging) for (const [row, visibility] of coverReadEntries) {
    const { dossierAsk: id, waitMet, askSeq, askRevision } = row.dataset;
    const item = views.messages.get(id), seq = Number(askSeq);
    if (!id || waitMet !== 'false' || !row.isConnected || !visibility.size || !Number.isSafeInteger(seq)) continue;
    if (item && (item.unread !== true || item.topic_id !== topic.id || item.seq !== seq ||
        revisionOf(item) !== Number(askRevision))) continue;
    if (!onScreen(row, panels, feedTop)) continue;
    if (!item) {
      // This cover can show an older decision beyond the loaded Record window.
      views.sighted(seq, seq, reportVisibleReading(seq, seq, [], { id, revision: Number(askRevision) }));
      continue;
    }
    shown.add(seq);
    arrivals.add(id);
  }
  sightNewArrivals(arrivals);
  if (!shown.size) return;
  for (const [from, through] of seenRanges([...views.messages.values()], seq => shown.has(seq), id => views.runOf(id), bootstrap.actor))
    views.sighted(from, through, reportVisibleReading(from, through, arrivals));
  if (arrivals.size) forgetSeenReplyOffers($('messages'), arrivals);
  let aboveChanged = false;
  for (const id of arrivals) aboveChanged = newAbove.delete(id) || aboveChanged;
  if (aboveChanged) { paintNewAbove(); paintNewBelow(); }
}
// A card counts as on screen when at least half of it, or of the viewport,
// shows it. The second holds exactly when the card crosses the viewport's
// middle line (a card that crosses it is wholly shown or covers half the
// viewport), which a zero-height root observes for a card of any height.
// The observers say when that changes; onScreen measures it as it is now,
// since a layout that moved since (a fill above the messages) is observed a
// frame late.
function readingFeedTop() {
  if (!desktopTopicBar?.visible) return 0;
  const top = feedViewportTop();
  const bar = desktopTopicBar.bar.getBoundingClientRect();
  return bar.bottom <= top + 1 ? bar.bottom : 0;
}

function onScreen(node, panels = floatingReadingPanels(), feedTop = readingFeedTop()) {
  if (stackFeed?.singleDossierWorkflow?.hiddenSource?.contains(node)) return false;
  return screenExposes(node.getBoundingClientRect(), node.closest?.('.message-window-body'), panels, feedTop);
}
function screenExposes(box, body, panels, feedTop = 0) {
  const bounds = body?.getBoundingClientRect();
  const top = bounds ? Math.max(0, bounds.top + body.clientTop) : feedTop;
  const bottom = bounds ? Math.min(innerHeight, bounds.top + body.clientTop + body.clientHeight) : innerHeight;
  const from = Math.max(box.top, top), through = Math.min(box.bottom, bottom);
  const middle = (top + bottom) / 2, shown = through - from;
  if (shown <= 0 || !(shown >= box.height / 2 || box.top <= middle && box.bottom >= middle)) return false;
  if (!bounds && !panels?.length) return true;
  const left = Math.max(0, box.left, bounds?.left ?? 0), right = Math.min(innerWidth, box.right, bounds?.right ?? innerWidth);
  if (right <= left) return false;
  const x = (left + right) / 2, y = (from + through) / 2;
  const owner = body?.closest('.message-window'), order = owner ? Number(owner.style.zIndex) : -Infinity;
  return !panels?.some(({ panel, order: above, box: layer }) =>
    panel !== owner && above > order && layer.left <= x && x <= layer.right && layer.top <= y && y <= layer.bottom);
}
const cardsSeen = (shown, test) => entries => {
  if (readingStopped || retired) return;
  for (const entry of entries) {
    const target = entry.target, id = target.dataset.id, seq = Number(target.dataset.seq);
    if (target.dataset.dossierAsk) {
      const visibility = coverReadEntries.get(target);
      if (test(entry)) visibility?.add(shown); else visibility?.delete(shown);
      continue;
    }
    if (!target.isConnected || target.dataset.floatingEntry !== undefined || messageEntries.get(id) !== target) continue;
    if (test(entry)) shown.add(seq); else shown.delete(seq);
    if (halfShown.has(seq) || atMiddle.has(seq)) seenEntries.set(seq, target);
    else if (seenEntries.get(seq) === target) seenEntries.delete(seq);
  }
  noteRead();
};
function observeReadEntry(entry) {
  if (readingStopped || entry.dataset.floatingEntry !== undefined || Object.hasOwn(entry.dataset, 'exchangePlaceholder')) return;
  cardObserver?.observe(entry); middleObserver?.observe(entry);
}
function forgetReadEntry(entry) {
  const seq = Number(entry.dataset.seq);
  if (seenEntries.get(seq) === entry) { seenEntries.delete(seq); halfShown.delete(seq); atMiddle.delete(seq); }
  cardObserver?.unobserve(entry); middleObserver?.unobserve(entry);
}
function stopReadTracking() {
  readingStopped = true;
  cardObserver?.disconnect(); middleObserver?.disconnect();
  seenEntries.clear(); halfShown.clear(); atMiddle.clear();
  coverReadEntries.clear();
}
function revokeMedia() {
  for (const url of mediaURLs) URL.revokeObjectURL(url);
  mediaURLs.clear();
  for (const release of readerFileDownloads) release();
}
async function present(presentation, timing = null) {
  if (presentation.surface === 'card') { cardReplies?.surface(presentation)?.show(presentation); cardReplies?.paint(); return; }
  if (presentation.surface === 'inline') {
    inline.show(presentation);
    topicAgents?.day?.paintComposer();
    topicAgents?.page?.topicRoster?.paintFirst();
    if (presentation.editors.reply.openingRecovery) {
      const discoveryStarted = timingCall(timing, 'span', 'recovery_discovery');
      inlineDiscovery = recoverInlineVersions(presentation);
      discoveryStarted?.();
      return;
    }
  } else {
    // A newly opened cold source consumes a canonical slot immediately,
    // without waiting for another arrival to retire passive feed records.
    if (views?.windowOptions && views.messages.size) {
      const pressured = Boolean(views.windowPressure);
      if (views.trimWindow().length) paintViews('messages');
      else if (pressured !== Boolean(views.windowPressure)) paintWindowGaps();
    }
    retainRevisionTargets(presentation);
    offerAuthor(presentation);
    let dossierError = null;
    const dossier = presentation.source.dossier;
    const hasDossier = dossier?.root_id && typeof dossier.alone === 'boolean' && dossier.first;
    const readDossier = () => readReaderDossier(presentation, (name, args) =>
      api.view(name, args, { readClass: 'foreground', timing: presentation.timing }));
    if (!hasDossier) {
      try { await readDossier(); }
      catch (error) { dossierError = error; }
    }
    if (!registry.isCurrent(presentation)) return;
    revokeMedia(); reader.presentation = presentation;
    delete $('reader').dataset.discovered;
    reader.show(presentation.source, presentation.editors, { opener: presentation.opener, topics: [topic], presentation, mode: presentation.mode });
    // The admitted source supplies the initial title. Refresh its placement
    // without holding the text or composing controls for that lookup.
    if (hasDossier) readDossier().then(loaded => {
      if (loaded && registry.isSourceCurrent(presentation)) paintReaderTitle();
    }).catch(() => { /* The admitted title remains readable. */ });
    $('source-body').classList.toggle('notebook-reading-source', presentation.source.source_ref.kind === 'memory');
    receiveNotebookQuote(presentation);
    cardReplies?.paint();
    if (presentation.fromCardReply) {
      if (presentation.fromCardReply.wide && !reader.narrow.matches) reader.temporaryWide = true;
      reader.widenInlineReply?.(); reader.applyLayout();
    }
    if (presentation.sourceUnavailable) reader.notice('The source is unavailable. Your private writing is kept.');
    else if (dossierError) reader.notice(['Dossier name could not be read. The message and your writing are kept.', dossierError]);
    const shown = presentation.source.source_ref;
    if (presentation.mark && !presentation.sourceUnavailable && shown.kind === 'message') {
      marks.learn(shown.id, presentation.mark.mark_revision, { topicId: presentation.source.topic_id, seq: presentation.source.seq });
    }
    paintReaderMark();
    noteRead();
    pageShown = shown.kind === 'memory' && !presentation.sourceUnavailable ? presentation : null;
    notePageRead();
  }
  const discoveryDone = timingCall(timing, 'span', 'recovery_discovery');
  const discovery = Promise.all(Object.values(presentation.editors).map(editor => discover(presentation, editor)));
  if (presentation.surface === 'inline') { inlineDiscovery = discovery.finally(discoveryDone); return; }
  // data-discovered says this showing's discovery has finished: the source's
  // earlier copies were looked for, every copy found is listed, and Review is
  // drawn from them. A lookup that fails also finishes it. Its failure shows in
  // the Reader's notice while that writing is still the one shown, and the list
  // stays as the lookup left it: unchanged if it failed before listing a page,
  // that page if it failed after (settling image copies). Later checks (a
  // deferred copy checked again, a save's cleanup, file and send recovery) are
  // their own events and may still change Review. Showing a source starts it
  // unmarked, and only its latest showing's discovery marks it; choosing Reply
  // or Note keeps the showing.
  const showing = ++readerShowings;
  discovery.then(() => { if (showing === readerShowings) $('reader').dataset.discovered = 'true'; });
  registry.neighbors(presentation).then(neighbors => {
    if (!neighbors || !registry.isSourceCurrent(presentation)) return;
    takeNeighbors(registry.current, neighbors);
  }).catch(error => { if (registry.isSourceCurrent(presentation)) reader.notice(error); });
  sourceAttachments(presentation);
}
// The Reader's ↑ and ↓ follow the page as shown (stack-order.mjs,
// readerSteps): ↑ the message above, ↓ the one below, down a stack to its
// newer replies and on to the stack below, over a dossier put below a closed
// More. next is the one above, previous below. Every neighbour leaves through
// its one exit (stepTarget): shown on the page, or not loaded by it. Another
// topic's message (opened from an About link) is no part of this page's view.
function onPage(presentation, core) {
  const here = presentation?.source?.topic_id === topic?.id;
  return readerSteps(presentation?.source?.source_ref, core, here ? stackPage(stackState($('messages')), feedMessages()) : null);
}
// Core's word on the Reader's neighbours is kept with what it shows (core),
// and what ↑ and ↓ may step to is worked out from it and the page as shown
// now: when the neighbours are read, and each time the page's stacks are
// drawn again while the Reader is open (another device put one aside, More
// opened), so the buttons never offer a message the page no longer shows.
function takeNeighbors(presentation, core) {
  presentation.core = core;
  presentation.neighbors = onPage(presentation, core);
  // While a message is edited the Reader steps nowhere; what it may step to once the edit ends is kept for then.
  if (reader?.editing) { reader.stepsBefore = [!presentation.neighbors.previous, !presentation.neighbors.next]; return; }
  $('previous-message').disabled = !presentation.neighbors.previous; $('next-message').disabled = !presentation.neighbors.next;
}
// Everything placed by what the page shows is placed again each time the
// stacks are drawn (More opened or closed, Only new, an act, another device):
// the Reader's ↑ and ↓, the New line and Earlier messages.
function stacksRedrawn(center = null) {
  if (center) {
    paintDossierEnds(center);
    return;
  }
  if (singleDossier?.enabled && singleDossier.root) singleDossier.notify();
  messageWindows?.sync();
  if (views?.dossierPaging && !readingStopped) {
    const rows = new Set($('messages').querySelectorAll('[data-dossier-ask]'));
    if (messageWindows?.hasCovers) {
      for (const row of messageWindows.layer.querySelectorAll('.dossier-cover [data-dossier-ask]')) rows.add(row);
    }
    for (const row of coverReadEntries.keys()) if (!rows.has(row)) {
      forgetReadEntry(row);
      coverReadEntries.delete(row);
    }
    for (const row of rows) if (!coverReadEntries.has(row)) {
      coverReadEntries.set(row, new Set());
      observeReadEntry(row);
    }
  }
  reader?.keepReplyVisible();
  const presentation = registry?.current;
  if ($('reader').open && presentation?.core && registry.isSourceCurrent(presentation)) takeNeighbors(presentation, presentation.core);
  if (views) placeLine();
  if (views?.windowOptions) paintWindowGaps();
  paintDossierEnds();
  if (openDossiers) {
    const feed = $('messages'), state = stackState(feed), sections = new Map();
    for (const stack of state.stacks) {
      const section = state.sections.get(stack.id);
      if (section?.parentElement === feed && !state.below.has(stack.id)) sections.set(section, stack.dossier);
    }
    openDossiers.observeSections(sections);
  }
}
function paintDossierEnds(center = null) {
  if (!cardScroll) return;
  const feed = $('messages'), state = stackState(feed), full = new Map();
  const messages = feedMessages();
  if (!feed.hidden) for (const section of center ? [center] : state.sections.values()) {
    if (section.hidden || preparedDossierOf(section) || !section.isConnected) continue;
    const replies = wholeFoldedReplies(section);
    for (const id of [section.dataset.fullFirst, section.dataset.fullLatest, ...(replies ?? [])]) {
      if (!id || messageWindows?.isMoved(id) || state.folded.has(id) || state.earlierRows.has(id) || !drawn(feed, id)) continue;
      const item = messages.get(id), entry = messageEntries.get(id);
      if (entry && item && (!item.acts?.folded || replies?.has(id))) full.set(cardIn(entry), item);
    }
  }
  cardScroll.dossierEnds(full);
}
// A Notebook page shown in the Reader is read once the person can see it, as
// a message is (noteRead): in a visible, focused page. One shown in the
// background, such as a Reader restored on load, is read when the page comes
// forward, if it is still the one shown.
let pageShown = null;
function notePageRead() {
  const presentation = pageShown;
  if (!presentation || document.visibilityState !== 'visible' || !document.hasFocus()) return;
  pageShown = null;
  if (registry.isSourceCurrent(presentation) && !presentation.sourceUnavailable) run(() => readPage(presentation));
}
// A read Core did not record says so in the Reader, and the page keeps its
// light. A page the person read at an older revision shows what changed
// since then.
// One that met no Theseus is read again once the page reaches it.
async function readPage(presentation) {
  const current = () => registry.isSourceCurrent(presentation) && !presentation.sourceUnavailable;
  const again = error => owe(error, 'page read', () => { if (current()) { pageShown = presentation; notePageRead(); } });
  let since;
  try { since = await pageReads.opened(presentation.source); }
  catch (error) { if (current()) { reader.notice(error); again(error); } return; }
  if (since === null || !current()) return;
  const ref = { ...presentation.source.source_ref, revision: since };
  let earlier;
  try { earlier = checkedView(await registry.cleanup.list(options => api.view('source', ref, options)), bootstrap.instance_id); }
  catch (error) { if (current()) { reader.notice([`What changed since revision ${since} could not be read.`, error]); again(error); } return; }
  if (current()) reader.showChanges(since, earlier.body ?? '', presentation.source.body ?? '');
}
// A reply to someone else's message in this topic goes to its author unless
// the person removes them; the offer is made once for each reply editor, and
// not to an author the reply would not reach (switched off, or gone from the
// topic and its outcome's team), whose name would make the send refused.
function offerAuthor(presentation, reach = recipientReach) {
  const source = presentation.source, reply = presentation.editors.reply;
  if (presentation.sourceUnavailable || reply.offered !== undefined || source.source_ref.kind !== 'message' ||
      source.topic_id !== reply.context.topicId || !source.author || source.author === bootstrap.actor ||
      reach(source.author, reply.context.topicId)?.reachable === false) return;
  reply.offerAddressees([source.author]);
}
// A checked page of saved copies: the first page replaces what was listed,
// and a page that continues it is added, as the editor's image copies are.
function listCandidates(editor, page, continued, redraw = changed) {
  const known = continued ? candidates.get(editor.key) : null;
  candidates.set(editor.key, known ? { items: [...known.items, ...page.items], nextCursor: page.nextCursor } : page);
  redraw(editor);
}
// The local editor owns its draft before this runs. Listing other writers'
// copies can wait on cleanup and the server without holding the page open.
async function recoverInlineVersions(presentation) {
  const editor = presentation.editors.reply, owner = registry;
  const current = () => !owner.disposed && owner.inline === presentation && owner.sessions.get(editor.key)?.editor === editor;
  if (editor.openingRecovery === 'checking') {
    // The composer has painted this state. Move pending submissions to it.
    paintSubmittedWriting();
  } else {
    editor.openingRecovery = 'checking';
    changed(editor);
  }
  const complete = await discover(presentation, editor, current);
  if (!current()) return;
  editor.openingRecovery = complete ? null : 'retry';
  keepListAnchor(() => changed(editor));
  if (complete) owner.resumeSession(owner.sessionFor(editor));
}
async function discover(presentation, editor, owns = () => registry.isCurrent(presentation, editor)) {
  const discovery = editor.versionDiscovery = (editor.versionDiscovery ?? 0) + 1;
  const current = () => editor.versionDiscovery === discovery && owns();
  const openingRead = editor.openingRecovery === 'checking' ? registry.cleanup.openingRead(current) : undefined;
  try {
    let cursor;
    while (cursor !== null) {
      const page = await registry.recoveryCandidates(editor, { limit: 10, cursor },
        (page, continued) => listCandidates(editor, page, continued), openingRead);
      if (!current()) return false;
      cursor = page.nextCursor ?? null;
    }
    const conflict = editor.conflict;
    if (current() && conflict && conflict.remote === undefined && !editor.authorityRecovery) {
      const readOptions = registry.cleanup.partitioned && editor.openingRecovery === 'checking' ? { readClass: 'background' } : undefined;
      const state = validate(await api.view('editor_state', { source_ref: editor.sourceRef, topic_id: editor.context.topicId }, readOptions));
      registry.validateState(state, editor.sourceRef, editor.context.topicId);
      if (current() && editor.conflict === conflict) { conflict.remote = editor.context.kind === 'note' ? state.note : state.draft; changed(editor); }
    }
    return current();
  } catch (error) {
    if (current() && registry.isCurrent(presentation, editor)) writingSurface(presentation).notice(error);
    return false;
  }
}
// Rows a foreground read deferred were checked again: what the page lists for
// exactly those rows is replaced, a copy that moved is added, and every other
// listed copy stays.
// It runs inside the cleanup task that rechecked them, so no discovery or
// image change lands between the recheck and this patch.
function rechecked(session, ids, page) {
  const editor = session.editor, validated = registry.applyRecheck(editor, ids, page);
  if (!validated) return;
  const known = candidates.get(editor.key), kept = new Map(page.items.map(row => [row.id, row]));
  if (known) {
    const items = known.items.flatMap(row => kept.has(row.id) ? [kept.get(row.id)] : ids.includes(row.id) ? [] : [row]);
    const listed = new Set(items.map(row => row.id));
    candidates.set(editor.key, { ...known, items: [...items, ...page.items.filter(row => !listed.has(row.id))] });
  }
  changed(editor);
  validated.catch(error => {
    const presentation = presentationFor(editor);
    if (registry.isCurrent(presentation, editor)) writingSurface(presentation).notice(error);
  });
}
// One attachment of a source: an existing thumbnail beside Open for a verified
// inline image (653); Open still fetches it, shows it in place and offers the
// file to save. The thumbnail keeps 651's new-tab act. current() says the place it was
// offered from still shows that source; a refusal goes to notice, and an open
// that succeeds sends notice('') to say an earlier refusal no longer holds.
// Focus pressed onto Open moves to Download, or back to Open on a refusal,
// unless the person has put it somewhere else meanwhile.
function attachmentControl(attachment, sourceRef, current, notice, keepURL = url => mediaURLs.add(url)) {
  if (attachment.removal) return node('span', removedAttachmentText(attachment), 'attachment-label attachment-removal');
  const host = node('span', undefined, 'attachment-label');
  const available = () => host.isConnected && current();
  const unplaced = () => !document.activeElement || document.activeElement === document.body;
  const messagePicture = sourceRef?.kind === 'message' && isPictureAttachment(attachment);
  const read = () => messagePicture
    ? api.media(bootstrap.instance_id, attachment, sourceRef, { messagePicture: true })
    : api.media(bootstrap.instance_id, attachment, sourceRef);
  const show = button(`Open ${attachment.name ?? 'attachment'}`, async () => {
    if (!available()) return;
    const held = document.activeElement === show;
    show.disabled = true;
    try {
      const media = await read();
      if (!available()) return;
      const url = URL.createObjectURL(media.blob);
      keepURL(url); host.replaceChildren(); host.classList.remove('attachment-control');
      if (media.inline) { const image = node('img'); image.alt = attachment.name; image.src = url; host.append(image); }
      const download = node('a', `Download ${attachment.name}`); download.href = url; download.download = attachment.name; host.append(download);
      notice('');
      if (held && unplaced()) download.focus();
    } catch (error) { if (available()) notice(error); }
    finally { if (available() && show.isConnected) { show.disabled = false; if (held && unplaced()) show.focus(); } }
  }); host.append(show);
  // Use the same picture types as cards. Other files keep Open alone.
  if (messagePicture || (attachment.inline === true && isPictureAttachment(attachment))) {
    host.classList.add('attachment-control'); show.classList.add('attachment-open');
    const key = JSON.stringify(['attachment', sourceRef ?? 'own', attachment.id, attachment.sha256]);
    paintThumb(host, key, async () => {
      // A queued read belongs only to the control still offering this source.
      // Open may already have replaced it, or its page may have moved on.
      const currentImage = () => !retired && available() && show.isConnected;
      if (!currentImage()) return null;
      const media = await read();
      return currentImage() && media.inline ? media.blob : null;
    });
  }
  return host;
}
// One of a Notebook page's images, read through the page at ref (page-image.mjs): the Reader's and a page in place.
async function pageImage(attachment, ref) { return (await api.media(bootstrap.instance_id, attachment, ref)).blob; }
function sentAttachmentControl(attachment, sourceRef, current, notice, { topicId = topic?.id, downloads } = {}) {
  if (attachment.removal) return node('span', removedAttachmentText(attachment), 'attachment-label attachment-removal');
  if (isPictureAttachment(attachment) && (sourceRef?.kind === 'message' || attachment.inline === true))
    return readerPicture(attachment, sourceRef, current, notice, topicId);
  const control = node('button'); control.type = 'button';
  return sentFileTile(control, { attachment, source: sourceRef, topicId, api, instanceId: bootstrap.instance_id,
    current: () => control.isConnected && current(), notice, downloads });
}

function drawCoverImage(attachment, messageId, topicId, className = 'cover-payload-image') {
  const host = node('span', undefined, className);
  const source = { kind: 'message', id: messageId }, page = shell.page;
  const available = () => host.isConnected && shell.page === page && !retired && !api.signedOut &&
    !topicUnavailable && !authorityReviewPending() && !host.closest('[hidden], details:not([open]), dialog:not([open])');
  paintThumb(host, JSON.stringify([source, attachment.id, attachment.sha256]), async () => {
    if (!available()) return null;
    const media = await api.media(bootstrap.instance_id, attachment, source, { messagePicture: true });
    return available() && media.inline ? media.blob : null;
  }, undefined, { alt: 'Open ' + (attachment.name || 'cover image'), cardControl: true,
    imageSource: { attachment, source_ref: source, topic_id: topicId, useMessagePictures: className === 'cover-payload-image' } });
  bindAttachmentMenu(host, { ...attachmentActions({ attachment, source, topicId, api,
    instanceId: bootstrap.instance_id, current: available, notice: () => {}, inline: true }),
    anchor: () => host.querySelector('img') });
  return host;
}

function drawCoverPayloadFiles(words, messageId, topicId, imageId, hero, removedIndices) {
  const additional = file => file.id !== imageId &&
    (file.removal || !isPictureAttachment(file) || !sameCoverPicture(hero, file));
  const known = views && feedMessages().get(messageId);
  const host = node('span', undefined, 'attachments cover-payload-files');
  const page = shell.page, source = { kind: 'message', id: messageId };
  const current = () => host.isConnected && shell.page === page && !retired && !api.signedOut &&
    !topicUnavailable && !authorityReviewPending() && !host.closest('[hidden], details:not([open]), dialog:not([open])');
  const line = node('span'); line.setAttribute('role', 'status'); line.tabIndex = -1;
  const paint = attachments => {
    // Cover acts can learn of a removal before the feed. Message edits only
    // append files, so normalize the same positions in both snapshots.
    const visibleFiles = list => removedIndices ? list.map((file, index) =>
      removedIndices.includes(index) ? { ...file, removal: true } : file) : list;
    const files = visibleFiles(attachments);
    const original = JSON.stringify(files);
    const showing = () => {
      if (!current()) return false;
      const latest = views && feedMessages().get(messageId);
      return !latest || latest.topic_id === topicId && !latest.withheld && !latest.removal &&
        JSON.stringify(visibleFiles(latest.attachments ?? [])) === original;
    };
    paintSentAttachmentTiles(host, files.filter(additional), { source, topicId, api, instanceId: bootstrap.instance_id,
      pictureAttachments: files,
      current: showing, notice: failure => showLine(line, failure || '') });
    host.append(line);
  };
  if (known?.topic_id === topicId) {
    if (!known.withheld && !known.removal && known.attachments?.some(additional)) {
      words.append(host);
      paint(known.attachments);
    }
    return;
  }
  const reveal = button('Show attachments', async () => {
    if (!current()) return;
    reveal.disabled = true;
    try {
      const item = checkedView(await api.view('source', source, { readClass: 'foreground' }), bootstrap.instance_id);
      if (!current()) return;
      if (item.topic_id !== topicId || item.source_ref?.id !== messageId || item.withheld || item.removal)
        throw Error('The attachments are unavailable.');
      const focused = document.activeElement === reveal;
      reveal.remove();
      paint(item.attachments ?? []);
      if (!item.attachments?.some(additional)) showLine(line, 'No attachments.');
      if (focused) {
        const target = host.querySelector('button, img');
        (target ?? line).focus();
      }
    } catch (error) {
      if (current()) { showLine(line, error); reveal.disabled = false; }
    }
  });
  words.append(host);
  host.append(reveal, line);
}

const notebookAttachmentOptions = (source, current, notice) => ({
  source: source.source_ref, scope: source.owner_scope, topicId: source.topic_id ?? (source.owner_scope?.kind === 'topic' ? source.owner_scope.id : null),
  api, instanceId: bootstrap.instance_id, current, notice,
});

function notebookPictureMenu(host, attachment, source, current, notice) {
  bindAttachmentMenu(host, { ...attachmentActions({ ...notebookAttachmentOptions(source, current, notice), attachment, inline: true }),
    anchor: () => host.querySelector('img') });
}
// Reader pictures share the thumbnail reader's verified bytes and lifecycle,
// and scroll below the message's words at the width of its reading pane.
function readerPicture(attachment, sourceRef, current, notice, topicId = topic?.id, pictures) {
  const host = node('div', undefined, 'reader-picture');
  const name = attachment.name || 'Image';
  const available = () => !retired && host.isConnected && current();
  const key = JSON.stringify(['attachment', sourceRef, attachment.id, attachment.sha256]);
  const savedSize = attachment.content_type === 'image/png' && attachment.width > 0 && attachment.height > 0
    ? attachment : undefined;
  const paint = () => paintThumb(host, key, async () => {
    if (!available()) return null;
    try {
      const media = await api.media(bootstrap.instance_id, attachment, sourceRef, { messagePicture: true });
      if (!available()) return null;
      if (!media.inline) throw Error('This picture is unavailable.');
      notice('');
      return media.blob;
    } catch (error) { if (available()) notice(error); return null; }
  }, image => {
    host.prepend(image);
    setInlineImageRatio(image, savedSize);
  }, { alt: name, imageSource: { attachment, source_ref: sourceRef, topic_id: topicId, pictures } });
  const retry = button(`Retry ${name}`, paint);
  retry.classList.add('reader-picture-retry');
  const open = node('button', 'Open in new tab', 'reader-picture-open');
  open.type = 'button';
  open.onclick = event => {
    if (!available()) return;
    if (sourceRef?.kind === 'message') openImageTab({ attachment, source_ref: sourceRef, pictures }, open, bootstrap);
    else openThumbnail(host.querySelector('img'), event);
  };
  host.append(retry, open);
  bindAttachmentMenu(host, { ...attachmentActions({ attachment, source: sourceRef, topicId, api,
    instanceId: bootstrap.instance_id, current: available, notice, inline: true }),
    anchor: () => host.querySelector('img') });
  paint();
  return host;
}
function sourceAttachments(presentation) {
  const { source_ref: ref, attachments } = presentation.source;
  const picture = attachment => ref.kind === 'message' && isPictureAttachment(attachment);
  const items = attachments ?? [];
  const pictureSources = messagePictures(items, ref, presentation.source.topic_id);
  const pictures = reader.sourcePictures;
  pictures?.replaceChildren();
  const host = $('source-attachments');
  host.replaceChildren();
  const removed = [];
  const current = () => registry.isSourceCurrent(presentation) && !registry.current.sourceUnavailable && !registry.current.availabilityUnconfirmed;
  // A refusal names its attachment. An open clears the notice only if this
  // attachment wrote it last and it still says that, so it never wipes another
  // attachment's refusal or anything said since.
  let last = null;
  for (const attachment of items) {
    if (attachment.removal) {
      removed.push(sentAttachmentControl(attachment, ref));
      continue;
    }
    const mine = {};
    const notice = failure => {
      if (failure) { mine.said = [`${attachment.name ?? 'attachment'}:`, failure]; last = mine; reader.notice(mine.said); }
      else if (last === mine && $('reader-notice').textContent === lineText(mine.said)) { reader.notice(''); last = null; }
    };
    if (picture(attachment)) pictures.append(readerPicture(attachment, ref, current, notice, presentation.source.topic_id, pictureSources));
    else host.append(sentAttachmentControl(attachment, ref, current, notice, {
      topicId: presentation.source.topic_id, downloads: readerFileDownloads }));
  }
  host.append(...removed);
  reader.placeEnd?.();
}

function currentReplyTarget(presentation, ref, destination) {
  // A Waiting reply keeps its original editor while the author can edit the
  // Ask. Use the current question for display without changing the source
  // identity used to validate the editor and the send.
  const question = ref.sourceRef?.kind === 'message' && personPage?.replyQuestion(ref.sourceRef.id, ref.topicId);
  const shown = question && presentation?.source
    ? { source: { ...presentation.source, body: question.excerpt } } : presentation;
  const target = replyTarget(shown, ref, destination);
  if (target && question) target.dossier = question.dossier_title;
  return target;
}

function paintComposerTarget(host, editor, presentation) {
  const topicId = editor?.context.topicId;
  const destination = topic?.id === topicId ? topic : presentation?.replyDestination ??
    ((personPage || presentation?.surface === 'card') && presentation?.topic?.id === topicId ? presentation.topic
      : { title: conversationPlace(topicId)?.name ?? topicRail?.title(topicId) });
  const target = currentReplyTarget(presentation, { sourceRef: editor?.sourceRef, topicId }, destination);
  paintReplyTarget(host, target, target?.dossier);
}

let checkingReplyTarget = null;
async function checkReplyTarget(editor, presentation, host,
  { sourceRef, topicId } = { sourceRef: editor.sourceRef, topicId: editor.context.topicId }, stillReviewing = () => true) {
  if (sourceRef.kind !== 'message') return undefined;
  if (checkingReplyTarget?.()) return null;
  const owner = registry, shown = topic, source = presentation.source, ref = editor.sourceRef;
  const { localVersion, clientCycleId } = editor;
  // A confirmation belongs to the same open composer and writing it described.
  const current = () => !retired && registry === owner && topic?.id === shown?.id &&
    owner.isCurrent(presentation, editor) && presentation.source === source &&
    editor.sourceRef === ref && editor.localVersion === localVersion && editor.clientCycleId === clientCycleId &&
    !editor.unavailable && !editor.authorityRecovery && !presentation.availabilityUnconfirmed && stillReviewing();
  checkingReplyTarget = current;
  try {
    const { topic: destination } = await foregroundRead(owner.cleanup, async options =>
      checkedView(await api.view('reply_destination', { topic_id: topicId }, options), bootstrap.instance_id), current);
    if (!current()) return null;
    if (destination?.id !== topicId || typeof destination.archived !== 'boolean')
      throw Error('The reply destination could not be confirmed. Your writing is kept.');
    const target = currentReplyTarget(presentation, { sourceRef, topicId }, destination);
    if (!target) throw Error('The reply’s source could not be confirmed. Your writing is kept.');
    if (host) {
      presentation.replyDestination = destination;
      paintReplyTarget(host, target, target.dossier);
    }
    const different = topicId !== shown?.id;
    if (different || target.archived) {
      const dialog = $('reply-target-confirm');
      const confirm = () => confirmReplyTarget(dialog, target, different ? shown?.title ?? personPage?.person?.name ?? 'People' : null);
      const approved = personPage ? await personPage.confirmReply(sourceRef.id, topicId, dialog, confirm) : await confirm();
      if (!approved) return null;
    }
    return current() ? target.archived : null;
  } catch (error) {
    if (!current()) return null;
    throw error;
  } finally {
    if (checkingReplyTarget === current) checkingReplyTarget = null;
  }
}
// Own editable words act on a plain mouse release. Foreign and read-only
// cards keep their reply and Reader gestures.
let editBodyClick = null, editPointer = null, openingWordEdit = null;
const editClickControl = target => {
  const control = target?.closest?.('a, button, input, textarea, select, img, [contenteditable], [role="button"], .image-thumb, .feed-fence-copy, .message-bar, .stack-head, .fold-line, .replied-mark, .note-corner, .cover-refresh-glyph, .stack-new-action');
  // The card itself has role=button for Space; its body is still the body.
  return control && !control.classList.contains('message-card');
};
const editClickDelay = 500;
const plainPointerClick = event => event.button === 0 &&
  !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
const desktopTextClick = event => editPointer?.type === 'mouse' && !editPointer.dragged &&
  plainPointerClick(event) &&
  window.matchMedia('(hover:hover) and (pointer:fine)').matches;
const cardEditWords = target => {
  if (editClickControl(target)) return null;
  const plain = target?.closest?.('.message-preview');
  if (plain?.parentElement?.classList.contains('message-card')) return plain;
  const designed = target?.closest?.('.inline-code-editable')?.closest('[data-designed-words]');
  return designed?.closest('.message-card') ? designed : null;
};
// Extend a double-click only to the card's own padding and waiting line.
// Sibling tools, folded headers and nested replies have their own actions.
function editCardPadding(target) {
  const card = target.closest('.message-card');
  if (target === card || target.closest('.reply-wait')?.parentElement === card) return card;
  // The design's layout can own the margin outside the formatted words.
  return card && target.closest('.designed-card')?.parentElement === card &&
    target.querySelector('[data-designed-words]') ? card : null;
}
const messageEditShowing = () => Boolean(messageEdit?.host || reader?.editing);
const activeMessageField = () => messageEdit?.view?.field ?? reader?.editing?.field;

function editOwnWords(event, cardWords) {
  const previous = openingWordEdit;
  if (retired || !reader || !bootstrap || event.defaultPrevented || event.detail < 1 ||
      messageEdit && (!previous || messageEditShowing())) return false;
  const twice = event.detail === 2;
  const presentation = reader.dialog.open ? readerTextEdit(event) : null;
  const target = event.target;
  // Designed prose has its own source offsets. Resolve it only for desktop
  // Edit so touch and other authors' card gestures keep their usual targets.
  const designed = target?.closest?.('[data-designed-words]');
  if ((twice || designed) && (editClickControl(target) ||
      target.closest('svg, .chip, .message-reactions, .message-author, .card-image, .attachments'))) return false;
  const words = designed ?? (presentation ? reader.sourceBody : cardWords);
  const card = !presentation && (words?.closest('.message-card') || (twice && editCardPadding(target)));
  if (!presentation && (!card || card.dataset.folded === 'true')) return false;
  const id = presentation ? presentation.source.source_ref.id : card?.dataset.id;
  const openingReply = card && card.hasAttribute('data-agent-day-reply');
  const surface = openingReply ? topicAgents?.day?.openingReplySurface(card) : null;
  if (!presentation && (reader.dialog.open || (openingReply && !surface?.current()) ||
      !mayEdit(openingReply ? surface.item : feedMessages().get(id), editRights()))) return false;
  const point = words && messageEditPoint(words, event.clientX, event.clientY);
  if (!point && (!twice || previous || messageEdit)) return false;
  event.preventDefault();
  event.stopImmediatePropagation();
  window.getSelection?.()?.removeAllRanges();
  if (editPointer.hadSelection) {
    if (presentation) reader.disarm();
    return true;
  }
  if (!point) {
    // Use the menu's end-of-message placement, even with a retained draft.
    run(() => presentation ? editMessage(id, $('reader-menu')) : editMessageInCard(id, null, surface));
    return true;
  }
  if (previous?.words === words && previous.point.selectWord && previous.point.gesture === readingGesture) return true;

  point.gesture = readingGesture;
  const opening = openingWordEdit = { words, point };
  opening.work = run(async () => {
    if (previous) await previous.work;
    if (openingWordEdit !== opening || readingGesture !== point.gesture) return;
    if (!presentation) await editMessageInCard(id, point, surface);
    else if (registry.isSourceCurrent(presentation)) await editMessage(id, $('reader-menu'), point);
  }).finally(() => {
    if (openingWordEdit === opening) openingWordEdit = null;
  });
  return true;
}

function finishSecondEditPress(accept) {
  const pending = openingWordEdit, press = pending?.press;
  if (!press) return;
  if (accept) pending.point.selectWord = true;
  else pending.point.gesture = press.previousGesture;
  pending.press = null;
  pending.point.release = null;
  press.finish();
}
function editAfterClicks(runEdit, words, abandoned) {
  const gesture = readingGesture;
  window.setTimeout(() => {
    if (readingGesture === gesture && words.isConnected && !retired && !messageEditShowing()) runEdit();
    else abandoned?.();
  }, editClickDelay);
}
const editClickMatches = event => {
  const first = editBodyClick;
  return first && !retired && !event.defaultPrevented && event.button === 0 && event.detail > 0 && editPointer?.type === 'touch' && !editPointer.dragged &&
    !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
    (event.detail >= 2 || event.timeStamp >= first.time && event.timeStamp - first.time <= 400) &&
    Math.hypot(event.clientX - first.x, event.clientY - first.y) <= 6 &&
    !editClickControl(event.target) && event.target?.closest?.('.message-preview')?.parentElement === first.card &&
    (!first.shown || cardReplies?.shown(first.id));
};
document.addEventListener('pointerdown', event => {
  finishSecondEditPress(false);
  // The link form closes on focusout, before click. That first surface
  // press dismisses it and keeps the selected words in place.
  const dismissingLink = messageEdit?.view?.marks?.form.hidden === false;
  editPointer = { type: event.pointerType, id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false,
    editSurface: !dismissingLink && messageEditSurface(activeMessageField(), event.target),
    hadSelection: window.getSelection?.()?.isCollapsed === false };
  if (event.pointerType !== 'touch') editBodyClick = null;
}, true);
for (const kind of ['pointermove', 'pointerup']) document.addEventListener(kind, event => {
  if (editPointer?.id !== event.pointerId) return;
  if (Math.hypot(event.clientX - editPointer.x, event.clientY - editPointer.y) > 4) editPointer.dragged = true;
  const pending = openingWordEdit;
  if (editPointer.dragged) finishSecondEditPress(false);
  else if (kind === 'pointerup' && pending?.press) {
    const accept = plainPointerClick(event) && pending.words.contains(event.target) && !editClickControl(event.target);
    finishSecondEditPress(accept);
  }
}, true);
document.addEventListener('pointercancel', event => {
  editBodyClick = null;
  if (editPointer?.id !== event.pointerId) return;
  editPointer.dragged = true;
  finishSecondEditPress(false);
}, true);
document.addEventListener('keydown', () => {
  editBodyClick = null;
  finishSecondEditPress(false);
}, true);
window.addEventListener('blur', () => finishSecondEditPress(false));
// Core may reply before the second press is released. Preserve native
// selection until release, then carry only a completed double-click into Edit.
document.addEventListener('mousedown', event => {
  const pending = openingWordEdit;
  if (!pending || event.defaultPrevented || event.detail !== 2 || !desktopTextClick(event) ||
      pending.point.gesture + 1 !== readingGesture || !pending.words.contains(event.target) ||
      editClickControl(event.target) || !messageEditPoint(pending.words, event.clientX, event.clientY)) return;
  const previousGesture = pending.point.gesture;
  pending.point.release = new Promise(finish => { pending.press = { finish, previousGesture }; });
  pending.point.gesture = readingGesture;
}, true);
document.addEventListener('click', event => {
  // Wait for the completed click or tap. A drag can end on the card even
  // when it began in the text. Don't let the byline fold the active edit.
  const field = activeMessageField();
  if (event.detail > 0 && plainPointerClick(event) && messageEditSurface(field, event.target)) {
    event.stopPropagation();
    if (!event.defaultPrevented && editPointer?.editSurface && !editPointer.dragged &&
        !field.readOnly && !field.composing && window.getSelection()?.isCollapsed !== false) {
      messageEdit.focusGesture = readingGesture;
      focusMessageEdit(field);
      // A fixed-height Reader textarea in WebKit can keep showing its
      // first line after setSelectionRange. Scroll only the field itself.
      if (field.tagName === 'TEXTAREA') field.scrollTop = field.scrollHeight;
    }
    return;
  }
  if (event.target?.closest?.('.inline-code-click') && plainPointerClick(event)) {
    editBodyClick = null;
    return;
  }
  const desktop = desktopTextClick(event);
  const words = desktop && cardEditWords(event.target);
  if (desktop && editOwnWords(event, words)) return;
  if (words && event.detail > 0) {
    const card = words.closest('.message-card');
    if (card.hasAttribute('data-agent-day-reply')) return;
    const readyReply = cardReplies?.shown(card.dataset.id);
    const defer = readyReply && !mayEdit(feedMessages().get(card.dataset.id), editRights()) &&
      !messageEditShowing() && messageEditPoint(words, event.clientX, event.clientY);
    if (defer || event.detail > 1) {
      event.stopImmediatePropagation();
      if (defer && event.detail === 1) {
        const timing = readyReply ? null : beginTiming('reply_open');
        const retire = () => timingCall(timing, 'retire', false);
        editAfterClicks(() => { if (!card.onclick(event, timing)) retire(); }, words, retire);
      }
      return;
    }
  }
  const first = editBodyClick, choice = editClickMatches(event);
  editBodyClick = null;
  if (!choice) return;
  event.preventDefault(); event.stopImmediatePropagation();
  // Only the accepted click replaces word selection; a drag stays a drag.
  document.defaultView.getSelection?.()?.removeAllRanges();
  run(async () => {
    const p = await first.opened;
    if (retired || !p || p.sourceUnavailable || !first.card.isConnected) return;
    if (registry.current === p && reader.dialog.open) return;
    if (!cardReplies?.shown(first.id)) return;
    return openMessageReader(first.id, first.card);
  });
}, true);
function rememberEditBodyClick(id, card, event, opened) {
  if (event?.detail > 0 && event.button === 0 && editPointer?.type === 'touch' && !editPointer.dragged &&
      !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
      event.target?.closest?.('.message-preview')?.parentElement === card && !editClickControl(event.target)) {
    const first = editBodyClick = { id, card, x: event.clientX, y: event.clientY, time: event.timeStamp, opened, shown: null };
    opened.then(p => { first.shown = p; if (!p && editBodyClick === first) editBodyClick = null; });
  }
}
// act: what the person's act of reading captured (Marks.capture), for a card
// or Read it; every other open passes none and clears nothing.
async function openSource(ref, opener, act = null, mode = 'reply', replyCard = null, { land = false, fromCardReply = false, timing = null, replyTopicId = topic.id, sourceShown = null, linkedWriting = null, still = () => true } = {}) {
  if (!still()) return null;
  if (holdCardReplyRestores && !linkedWriting) { status('Reply recovery is not ready.'); return null; }
  if (reader.pendingSource) reader.finishClose();
  if (ref.kind === 'message') clearVisitNew(ref.id);
  const request = ++opening, linkLanding = singleDossier?.enabled && land ? landingSerial : null;
  const from = registry.interactive, currentTopic = topic, currentViews = views, accessEpoch = listAccessEpoch;
  const samePage = source => still() && request === opening && !retired && !shell.peopleFenced && !api.signedOut &&
    topic?.id === currentTopic.id && views === currentViews && accessEpoch === listAccessEpoch &&
    !(source && ref.kind === 'message' && views.removals?.get(ref.id)?.kind === 'unsent');
  views.retain(views.currentItem, ref.kind === 'memory' ? ref.id : null);
  status('');
  try {
    const preview = reader.showAdmittedSource ? {
      currentSource: samePage,
      previewSource: (source, token) => {
        if (topicUnavailable || authorityReviewPending()) return null;
        const release = reader.showAdmittedSource(source, { opener, topics: [currentTopic], token });
        if (release) sourceShown?.();
        return release;
      },
    } : {};
    const presentation = await marks.open(registry, ref, { topicId: replyTopicId, opener, mode, replyCard, fromCardReply, timing, openingTrigger: sourceShown ? 'linked_reader' : undefined, linkedWriting, ...preview }, act);
    // A cancelled open can resolve null. Even a returned presentation must
    // still be the current, available source actually shown by the Reader.
    const source = presentation?.source;
    if (ref.kind === 'message' && presentation && samePage(source) &&
        presentation.token === registry.generation && registry.isCurrent(presentation) &&
        !presentation.sourceUnavailable && !presentation.availabilityUnconfirmed &&
        reader.dialog.open && reader.presentation === presentation && reader.source === source &&
        source?.instance_id === bootstrap.instance_id && source.source_ref?.kind === ref.kind &&
        source.source_ref.id === ref.id && source.source_ref.revision === ref.revision) {
      // A link's feed landing and Reader opening are one destination. Delegate
      // its sole release to landOn when loaded; otherwise the Reader owns it.
      sourceShown?.();
      const root = singleDossier?.enabled && land && source.topic_id === topic.id ? source.dossier?.root_id : null;
      if (root) {
        if (root !== singleDossier.root && linkLanding === landingSerial)
          await openSingleDossier(root, { restore: false, focus: false, serial: linkLanding,
            still: () => samePage(source) && registry.isCurrent(presentation) });
      } else if (!land || !landOn(ref.id, { windows: false })) releaseTopArrivals();
      return presentation;
    }
  }
  catch (error) {
    if (request === opening) {
      if (from?.surface !== 'inline' && registry.isCurrent(from)) reader.notice(error);
      else status(error);
    }
  }
  finally { if (request === opening) { views.retain(views.currentItem, null); reader.paintOffer(); } }
}
// Synchronous repaint owners retain writing, fields, card acts and More.
// Only recorded arrivals can own a continuous hold after that repaint.
// More keeps its existing landing rule. A card no longer drawn hands the hold
// to the next card below it. roomy gives back the room holdRoom kept.
let roomy = null, anchorDepth = 0, anchorWatch = null, anchorActing = false, listActAnchor = null, anchorHold = null;
let savedDossierHold = null, listEndHold = null, readingGesture = 0, dossierIntent = 0, heldReadingCard = null;
let scrollIntent = null;
const newAbove = new Set();
let newAboveButton = null;
// A later gesture owns its own place (including More and keyboard navigation).
// Reads/settlement have no gesture, so keep the acted identity until then.
for (const kind of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
  document.addEventListener(kind, event => {
    clearWritingPlace(kind === 'pointerdown' || kind === 'touchstart');
    // Horizontal momentum can still belong to the gesture that folded a card.
    const foldTail = kind === 'wheel' && listActAnchor?.folding &&
      Math.abs(event.deltaX) > Math.abs(event.deltaY) && continuingWheelSwipe(document, event);
    if (!foldTail) listActAnchor = null;
    readingGesture++; savedDossierHold = null; listEndHold = null; windowReadSerial++;
    if (kind !== 'wheel') {
      if (!(kind === 'keydown' && event.repeat && event.metaKey && event.key === 'ArrowRight')) dossierIntent++;
    } else if (!event.ctrlKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      // A vertical wheel can move the reading place even while the
      // preceding swipe's horizontal momentum is still being consumed.
      queueMicrotask(() => { if (!event.defaultPrevented) dossierIntent++; });
    }
  }, { capture: true, passive: true });
}
document.addEventListener('beforeinput', () => clearWritingPlace(), true);
function actedListCard(mark) {
  if (!mark || mark.list !== $('messages') || mark.views !== views) return null;
  const entry = entries(mark.list).find(node => node.dataset.id === mark.id);
  if (!entry?.isConnected || !drawn(mark.list, mark.id)) return null;
  const section = entry.closest('.reply-stack'), card = cardIn(entry);
  const dossier = stackState(mark.list).stacks.find(stack => stack.id === section?.dataset.stack)?.dossier;
  if (mark.title && dossier !== mark.dossier) return null;
  const node = mark.title ? [...(section?.querySelectorAll('.stack-rename, .stack-head-card > .stack-head') ?? [])]
    .find(node => node.getClientRects().length) : card.getClientRects().length ? card : entry;
  return node?.getClientRects().length && node.getBoundingClientRect().height > 0 ? { entry, node, mark } : null;
}
function feedOwnsField(node) {
  // Floating surfaces can be mounted in main. Their scroll ports own their
  // writing, even though their nodes are descendants of the feed's main pane.
  return $('main').contains(node) &&
    !node.closest?.('#new-message-sheet[open], .message-window, .for-you-window, .for-you-sheet, .notebook-window');
}

function feedInteraction(list) {
  if ($('new-message-sheet').open) return null;
  return interactionTarget(list, { writesHere: feedOwnsField, port: document.scrollingElement,
    lit: menu?.lit && cardIn(menu.lit) });
}

function captureListAnchor({ closingWriting = false, reading = null, coverChange = false, recordReading = null, interaction = null } = {}) {
  const at = document.activeElement, list = $('messages');
  const writing = !closingWriting && inline?.root.contains(at) && !$('new-message-sheet').open &&
    registry.isCurrent(registry.inline) && inView(inline.field);
  const field = !closingWriting && !writing && typingField(at) && feedOwnsField(at) && inView(at);
  const folding = listActAnchor?.folding ? actedListCard(listActAnchor) : null;
  if (folding) interaction = null;
  const acted = folding ?? (!interaction && !writing && !field ? actedListCard(listActAnchor) : null);
  const first = interaction || writing || field || acted ? null : reading ?? firstInView();
  const loading = first?.dataset.line === 'older';
  const coverReply = coverChange && first && firstCoverReading(list, first, feedMessages);
  const recordReply = recordReading && first && recordHistoryReading(list, recordReading, first);
  const anchor = interaction?.node ?? acted?.node ?? (writing ? inline.field : field ? at : loading ? list : recordReply || coverReply || first);
  const control = anchor === list && (first?.dataset.line === 'older') ? first : null;
  const cards = entries(list).filter(entry => drawn(list, entry.dataset.id));
  const cardHold = !interaction && !writing && !field && !acted && anchor !== list && list.contains(anchor);
  const cardSet = new Set(cards);
  const following = anchor ? cards.filter(card => card !== anchor && anchor.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING) : [];
  const preceding = anchor ? cards.filter(card => card !== anchor && card.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING).reverse() : [];
  const coverStack = anchor?.classList?.contains('dossier-cover') ? anchor.closest('.reply-stack') : null;
  // In a folded dossier the Record preview is the first surviving row
  // below the cover. Its message can be hidden.
  const record = coverStack?.querySelector(':scope > .stack-record-toggle');
  if (record?.getClientRects().length) following.unshift(record);
  const held = [anchor, ...following, ...preceding], backward = new Set(preceding);
  const box = anchor?.getBoundingClientRect();
  const coverAbove = coverChange && anchor?.classList?.contains('message-card') &&
    anchor.closest('.reply-stack')?.querySelector(':scope > .dossier-cover');
  const coverHeight = coverAbove ? coverAbove.getBoundingClientRect().height : 0;
  // Read the drawn window in one pass before painting. If the owner vanishes,
  // its neighbor keeps its own near edge, even when several cards go away.
  const tops = new Map([[anchor, acted ? acted.mark.top : box?.top]]);
  for (const node of following) tops.set(node, node.getBoundingClientRect().top);
  for (const node of preceding) tops.set(node, node.getBoundingClientRect().bottom);
  // Inside a long card, hold the line crossing the edge, so an image or
  // rewrap above that line is absorbed even when the card's own top stayed.
  let point = null;
  // For a passive cover update the sheet itself is the reference. A
  // surviving row can move inside it. An explicit selection still wins.
  if (cardHold && !(coverChange && coverStack) && tops.get(anchor) < 0) {
    const x = Math.max(1, Math.min(innerWidth - 1, box.left + box.width / 2));
    const caret = document.caretPositionFromPoint?.(x, 1), old = caret ? null : document.caretRangeFromPoint?.(x, 1);
    const text = caret?.offsetNode ?? old?.startContainer, offset = caret?.offset ?? old?.startOffset;
    if (text?.nodeType === Node.TEXT_NODE && anchor.contains(text)) {
      const range = document.createRange();
      range.setStart(text, offset); range.setEnd(text, Math.min(text.length, offset + 1));
      if (range.getClientRects().length) point = { range, text, words: text.data, top: range.getBoundingClientRect().top };
    }
  }
  const edge = control?.getBoundingClientRect().top, last = cards.at(-1), present = control ? new Set(entries(list)) : null;
  return { list, anchor, coverStack: coverStack?.dataset.stack, coverAbove, coverHeight, cards, cardSet, held, backward, tops, point, control, edge, last, present, y: window.scrollY,
    topicViews: views,
    acted, interaction: interaction ? captureInteraction(interaction) : null, baseline: Boolean(interaction || writing || field || acted || control || coverReply || recordReply || anchor !== cards[0] || tops.get(anchor) < 0),
    height: document.documentElement.scrollHeight,
    newest: entries(list).reduce((seq, card) => Math.max(seq, Number(card.dataset.seq) || 0), 0) };
}
// Called only around a product repaint, after it has placed actual records.
// Older pages, initial rendering, own sends and generic paints grant no owner.
function recordListArrivals(saved, revised = []) {
  if (!saved?.newest || saved.topicViews !== views || retired || topicUnavailable ||
      authorityReviewPending() || !saved.list.isConnected || saved.list.hidden) return;
  const changed = new Set(revised);
  saved.arrivals = new Map(entries(saved.list).flatMap(entry => {
    const item = views.messages.get(entry.dataset.id);
    return item && item.topic_id === topic.id && item.author_id !== bootstrap.actor &&
      messageEntries.get(item.id) === entry &&
      ((!saved.cardSet.has(entry) && item.seq > saved.newest) || changed.has(item.id)) ? [[entry, item]] : [];
  }));
}
// Record geometry in document coordinates: scrolling is a separate owner.
function arrivalLayout(saved) {
  const nodes = [saved.list, ...entries(saved.list)];
  return new Map(nodes.flatMap(node => {
    const box = node.getBoundingClientRect();
    return box.height > 0 ? [[node, { top: box.top + window.scrollY, left: box.left, width: box.width, height: box.height }]] : [];
  }));
}
function releaseRetiredAnchorReferences(saved) {
  // Repaint captured this snapshot before window disposal. Keep fallbacks
  // through restoration, then release detached cards before retaining a hold.
  const connected = node => Boolean(node?.isConnected);
  for (const key of ['cards', 'held']) saved[key] = saved[key].filter(connected);
  for (const key of ['cardSet', 'backward', 'present']) if (saved[key])
    saved[key] = new Set([...saved[key]].filter(connected));
  for (const key of ['tops', 'arrivals', 'arrivalOwners', 'arrivalLayout']) if (saved[key])
    saved[key] = new Map([...saved[key]].filter(([node]) => connected(node)));
  for (const key of ['last', 'control']) if (!connected(saved[key])) saved[key] = null;
  if (saved.point && !connected(saved.point.text)) saved.point = null;
  if (saved.interaction && !connected(saved.interaction.node)) saved.interaction = null;
  if (saved.acted && (!connected(saved.acted.entry) || !connected(saved.acted.node))) saved.acted = null;
}
function retainArrivalAnchor(saved, anchor = saved.anchor) {
  anchorHold = null;
  // Resize tracking keeps an active interaction through any layout change.
  // Arrival ownership still covers ordinary reading without an interaction.
  if (saved.interaction && anchorWatch) return;
  if (!saved.arrivals?.size || !anchor?.isConnected) return;
  saved.arrivalOwners = new Map([...saved.arrivals].filter(([entry]) =>
    entry.isConnected && drawn(saved.list, entry.dataset.id) && entry.getBoundingClientRect().height > 0 &&
    (entry.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)));
  if (!saved.arrivalOwners.size) return;
  releaseRetiredAnchorReferences(saved);
  saved.y = window.scrollY;
  saved.arrivalLayout = arrivalLayout(saved);
  anchorHold = saved;
}
function currentArrival(entry, item) {
  const current = views.messages.get(item.id);
  return current && current.topic_id === item.topic_id && revisionOf(current) === revisionOf(item) &&
    current.removal?.kind === item.removal?.kind && messageEntries.get(item.id) === entry;
}
// A size notification is evidence only when the recorded arrivals' own height
// explains every displaced card and the list. No residual page layout is held.
function arrivalLayoutChanged(saved) {
  if (saved.topicViews !== views || saved.y !== window.scrollY || topicUnavailable || authorityReviewPending() ||
      saved.interaction && !saved.interaction.current()) return null;
  const sheet = $('new-message-sheet');
  if (sheet.open && sheet.contains(saved.anchor)) return null;
  const before = saved.arrivalLayout, after = arrivalLayout(saved), growth = new Map();
  if (!before || before.size !== after.size) return null;
  for (const [entry, item] of saved.arrivalOwners) {
    if (!currentArrival(entry, item) ||
        !entry.isConnected || !drawn(saved.list, item.id) || !before.has(entry) || !after.has(entry)) return null;
    growth.set(entry, after.get(entry).height - before.get(entry).height);
  }
  const total = [...growth.values()].reduce((sum, height) => sum + height, 0);
  let shift = 0;
  for (const [node, old] of before) {
    const box = after.get(node);
    if (!box || box.left !== old.left || box.width !== old.width) return null;
    const height = node === saved.list ? total : growth.get(node) ?? 0;
    if (box.height - old.height !== height || box.top - old.top !== shift) return null;
    if (node !== saved.list) shift += height;
  }
  return [...growth.values()].some(n => n !== 0);
}
function restoreListAnchor(saved, { painted = false } = {}) {
  if (!saved || retired || !saved.list.isConnected || saved.list.hidden) return;
  // An arrival restoration may not reverse a scroll made since its capture.
  if (saved.arrivals?.size && saved.y !== window.scrollY) {
    const end = Math.max(0, document.documentElement.scrollHeight - innerHeight);
    const clampedByPaint = painted && end < saved.y && Math.abs(end - window.scrollY) <= 1;
    if (!clampedByPaint) { anchorHold = null; return; }
  }
  const { list, anchor, cards, cardSet, held, backward, tops, point, control, edge, last, present, acted } = saved;
  const landing = saved.dossierLanding;
  const section = landing && landing === savedDossierHold && landing.serial === landingSerial && dossierSection(landing.root);
  const afterAct = acted && actedListCard(acted.mark);
  // A wheel gesture ends the fold's anchor before the first scroll event.
  // Keep unconsumed top room through passive paints on either side of it.
  // A second paint of the same layout need not remove the extra scroll
  // range and immediately scroll back. Recalculate it when the end moves.
  const range = roomy?.coverRange;
  const keepRoom = afterAct ? roomy?.folding === afterAct.mark : roomy?.keepTop ||
    (range && range.limit === document.documentElement.scrollHeight - innerHeight);
  const coverRoom = saved.y > 0 && (saved.coverStack != null || range != null);
  if (!section && !keepRoom && roomy) { roomy(); roomy = null; }
  const landed = control && last ? loadedAfter(list, present, last) : null;
  if (landed && !section) { anchorHold = null; window.scrollBy({ top: landed.getBoundingClientRect().top - edge, behavior: 'instant' }); return; }
  if (acted && !afterAct && listActAnchor === acted.mark) listActAnchor = null;
  // A rebuilt stack can have a new sheet for the same cover. Resolve that
  // logical owner before trying any of the neighboring message cards.
  const replacement = saved.coverStack && !anchor.isConnected
    ? stackState(list).sections.get(saved.coverStack)?.querySelector(':scope > .dossier-cover') : null;
  const hold = section || afterAct?.node || (replacement?.getClientRects().length && replacement) ||
    held.find(node => node?.isConnected && (cardSet.has(node) ? drawn(list, node.dataset.id) &&
      (!acted || node.getBoundingClientRect().height > 0) : node.getClientRects().length));
  const interaction = hold === anchor ? saved.interaction : null;
  const line = hold === anchor && point?.text.isConnected && point.text.data === point.words && point.range.getClientRects().length ? point : null;
  if (hold && (section || coverRoom || saved.baseline || saved.arrivals?.size || hold !== anchor)) {
    const position = section ? undefined : interaction?.position ?? (line ? () => line.range.getBoundingClientRect().top
      : !afterAct && backward.has(hold) ? () => hold.getBoundingClientRect().bottom : undefined);
    const owner = hold === replacement ? anchor : hold;
    const top = section ? landing.offset : afterAct ? afterAct.mark.top : interaction?.top ?? line?.top ?? tops.get(owner);
    const atNaturalLimit = afterAct?.mark.folding && afterAct.mark.foldedFromAbove;
    // A cover can disappear or shrink by more than the feed can scroll
    // back. Close just that remainder, without leaving space above the list.
    const closeAtTop = !section && !afterAct && !backward.has(hold) &&
      ((saved.coverStack && !anchor.isConnected && !replacement) ||
       (saved.coverAbove && (!saved.coverAbove.isConnected || saved.coverAbove.getBoundingClientRect().height < saved.coverHeight)));
    // At the end of the last dossier, shortening the cover can remove the
    // page's own scroll range. Keep enough room for the sheet or successor.
    const delta = holdRoom(list, hold, top, position, Boolean(section || afterAct || interaction || coverRoom),
      Boolean(section || interaction || keepRoom),
      { naturalLimit: atNaturalLimit || Boolean(section && landing.saved),
        folding: afterAct?.mark.folding ? afterAct.mark : null, coverRoom, closeAtTop });
    if (Math.abs(delta) > (section ? 1 : 0)) {
      const y = window.scrollY, wanted = y + delta;
      // A whole-pixel scroll port can truncate fractional deltas. Round to
      // the nearest available pixel so consecutive paints do not add drift.
      const target = closeAtTop ? Math.max(0, wanted) : wanted;
      const requested = Number.isInteger(y) ? Math.round(target) : target;
      if (requested !== y) window.scrollBy({ top: requested - y, behavior: 'instant' });
      if (closeAtTop && wanted < -.5) closeCoverGap(hold, -wanted);
      if (roomy) roomy.scrollY = window.scrollY;
      // A bounded feed can add its next gap control after the message paint.
      // Reuse the same reading position if that paint restores scroll range.
      if (saved.retryEnd && !atNaturalLimit && !section && hold === anchor && wanted - window.scrollY > 1) {
        listEndHold = { anchor, views, y: window.scrollY, top: tops.get(anchor), point: line, gesture: readingGesture };
      }
    }
    // The natural end of the page can stop short of the header. Keep the
    // visible landing that fits instead of filling the view with padding.
    if (atNaturalLimit) afterAct.mark.top = hold.getBoundingClientRect().top;
    if (section) landing.y = window.scrollY;
    retainArrivalAnchor(saved, section || anchor);
  } else if (anchorHold === saved) anchorHold = null;
  // Older pages and the person's own writing never make this offer. Remember
  // arrivals by identity, so a later repaint or a new reply cannot lose it.
  if (saved.newest && hold?.isConnected) for (const entry of entries(list)) {
    if (saved.arrivals?.has(entry) && Number(entry.dataset.seq) > saved.newest && drawn(list, entry.dataset.id) &&
        views.messages.get(entry.dataset.id)?.author_id !== bootstrap.actor &&
        (bootstrap.actor_kind !== 'human' || visitNew?.has(entry.dataset.id)) &&
        inArrivalScope(entry.dataset.id) &&
        (entry.getBoundingClientRect().top < 0 ||
          interaction && entry.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)) newAbove.add(entry.dataset.id);
  }
}
function rememberListAnchor(landing = false) {
  if (landing) { anchorHold = null; listEndHold = null; anchorWatch?.interaction.rebase(); }
  if (retired || !$('messages')?.isConnected) return;
  paintNewAbove();
  anchorWatch?.observe();
  anchorWatch?.mutations.takeRecords();
}
function releaseTopArrivals(absorb = false, releaseReplyOrder = false) {
  const list = $('messages'), state = stackState(list), { waiting } = state;
  if (retired || topicUnavailable || authorityReviewPending() || !list.isConnected || list.hidden) return;
  const replyReleased = releaseReplyOrder && releaseReplyPlaces(list, { offscreen: absorb });
  const recordRoots = releaseReplyOrder ? deferredRecordRoots(list, { offscreen: absorb }) : [];
  if (!replyReleased && !waiting?.size && !recordRoots.length) return;
  const saved = absorb ? captureListAnchor({ interaction: feedInteraction(list) }) : null;
  const released = [...state.waitingMembers ?? waiting];
  anchorHold = listEndHold = null;
  for (const id of waiting) {
    const entry = messageEntries.get(id);
    if (entry?.isConnected) entry.hidden = false;
  }
  waiting.clear();
  anchorDepth++;
  try {
    applyDeferredRecordFolds(list, recordRoots);
    feedOf().arrange();
  } finally {
    anchorDepth--;
    if (saved) {
      saved.baseline = true;
      if (released.length) recordListArrivals(saved, released);
      restoreListAnchor(saved, { painted: true });
      anchorWatch?.interaction.rebase();
      moveReleasedArrivalsBelow(list);
      rememberListAnchor();
      paintNewBelow();
    }
  }
}
function noteReaderScroll(event) {
  if (!event) return;
  const { type, target, key } = event;
  if ((type === 'input' || type === 'keydown') && typingField(target)) {
    if (!scrollIntent?.reader) scrollIntent = { field: target };
    return;
  }
  if (type === 'wheel' || type === 'touchmove' ||
      type === 'pointerdown' && target === document.documentElement ||
      type === 'keydown' && /^(?:PageUp|PageDown|Home|End|ArrowUp|ArrowDown| )$/.test(key)) scrollIntent = { reader: true };
}
function clearScrolledRoom() {
  // The event from a compensation still belongs to its hold. Later scrolls
  // give back that room, even if a live paint runs before the scroll event.
  if (!roomy || roomy.scrollY === window.scrollY) return;
  // The browser can scroll the page to expose a caret without the reader
  // asking to give back the room that still holds their editor in place.
  if (roomy.field && scrollIntent?.field === roomy.field && roomy.field === document.activeElement) {
    roomy.scrollY = window.scrollY;
    return;
  }
  // Give back top room and the matching scroll offset together. Restoring
  // the styles may already have clamped the page to its new end.
  const y = window.scrollY, scroll = { y };
  roomy = roomy(scroll) ?? null;
  if (scroll.y !== y) {
    const target = Number.isInteger(y) ? Math.round(scroll.y) : scroll.y;
    const delta = target - window.scrollY;
    if (delta) window.scrollBy({ top: delta, behavior: 'instant' });
  }
  if (roomy) roomy.scrollY = window.scrollY;
  anchorHold = listEndHold = null;
  anchorWatch?.interaction.rebase();
}
function keepListAnchor(paint, act = null, { revised = [], incoming = false, closingWriting = false, coverChange = false, recordReading = null, pictureStrip = null, holdHeader = false, openingActs = null, centerFold = null } = {}) {
  // The transcript keeps its own top row or follows the bottom.
  if (views?.directMessages) return paint();
  // A refresh can paint after the port moved but before its scroll event.
  if (!anchorDepth) {
    writingPlaceScrolled();
    clearScrolledRoom();
  }
  const preserveReading = incoming || coverChange || recordReading !== null;
  const list = $('messages'), sourceViews = views, access = listAccessEpoch;
  if (pictureStrip && list.contains(pictureStrip)) {
    const entry = messageEntries.get(pictureStrip.closest('.message-card')?.dataset.id);
    holdHeader ||= headerArrivalEntries.has(entry) && topicHeaderInView();
  }
  const mayHold = !holdHeader && !act && !closingWriting && !anchorDepth && (!anchorActing || preserveReading);
  if (mayHold) anchorWatch?.interaction.settle();
  const interaction = mayHold ? feedInteraction(list) : null;
  const restoreWindows = mayHold || holdHeader ? messageWindows?.holdReadingPlace?.(pictureStrip) : null;
  const paintHeld = () => {
    if (act) {
      anchorHold = null;
      const entry = entries(list).find(node => node.dataset.id === act.id);
      listActAnchor = entry ? { list, views, id: act.id, folding: act.folding,
        title: !act.folding && (Boolean(act.anchor?.closest?.('.reply-stack:not([data-unframed=true]) > .stack-tools, .stack-head')) ||
          entry.getBoundingClientRect().height === 0),
        dossier: stackState(list).stacks.find(stack => stack.id === entry.closest('.reply-stack')?.dataset.stack)?.dossier } : null;
      const captured = actedListCard(listActAnchor);
      if (captured && inView(captured.node)) {
        const top = captured.node.getBoundingClientRect().top;
        const viewTop = act.folding ? feedViewportTop() : top;
        listActAnchor.foldedFromAbove = top < viewTop;
        listActAnchor.top = Math.max(top, viewTop);
      } else listActAnchor = null;
    }

    // Nested stack arrangements belong to the same repaint and the same hold.
    if (anchorDepth || anchorActing && !act && !centerFold && !preserveReading) return paint();
    if (holdHeader) {
      anchorHold = listEndHold = null;
      anchorDepth++;
      try { return paint(); }
      finally {
        anchorDepth--;
        restoreWindows?.();
        anchorWatch?.interaction.rebase();
        rememberListAnchor();
      }
    }
    // Each paint captures its own list and arrival identities. A saved
    // dossier replaces only the element and position used for restoration.
    if (anchorHold) {
      const changed = arrivalLayoutChanged(anchorHold);
      if (changed) restoreListAnchor(anchorHold);
      else if (changed === null) anchorHold = null;
    }
    const previous = anchorHold;
    anchorHold = null;
    const olderAnchor = previous?.anchor;
    const reading = olderAnchor?.isConnected && previous.cardSet.has(olderAnchor) &&
      drawn(list, olderAnchor.dataset.id) && inView(olderAnchor) ? olderAnchor : null;
    const saved = captureListAnchor({ closingWriting, reading, coverChange, recordReading, interaction });
    const opening = openingActs && captureActOpening(list, interaction, openingActs);
    if ((preserveReading || closingWriting) && saved.y > 0) saved.baseline = true;
    const end = listEndHold;
    listEndHold = null;
    saved.retryEnd = incoming;
    if (!act && !interaction && end && end.anchor === saved.anchor && end.views === views && end.y === saved.y && end.gesture === readingGesture) {
      saved.tops.set(end.anchor, end.top);
      saved.point = end.point;
      saved.baseline = true;
      saved.retryEnd = true;
    }
    // A folded center can be shorter than the viewport's current scroll
    // range. Use the dossier landing hold so later paints keep that room.
    if (centerFold) {
      const section = dossierSection(centerFold);
      if (section?.hasAttribute('data-center-dossier'))
        savedDossierHold = { root: centerFold, offset: section.getBoundingClientRect().top, y: window.scrollY,
          serial: landingSerial };
    }
    const landing = centerFold || !act && !interaction ? savedDossierHold : null;
    if (landing) {
      if (landing.serial === landingSerial && Math.abs(landing.y - window.scrollY) <= 1 && dossierSection(landing.root))
        saved.dossierLanding = landing;
      else savedDossierHold = null;
    }
    const priorReadingCard = heldReadingCard;
    if (interaction && !interaction.writing) heldReadingCard = interaction.node;
    anchorDepth++;
    try { return paint(); }
    finally {
      heldReadingCard = priorReadingCard;
      recordListArrivals(saved, revised);
      for (const [entry, item] of previous?.arrivalOwners ?? []) {
        if (currentArrival(entry, item) && !saved.arrivals?.has(entry)) {
          saved.arrivals ??= new Map();
          saved.arrivals.set(entry, item);
        }
      }
      anchorDepth--; restoreListAnchor(saved, { painted: true });
      if (opening) restoreOpeningFrame(opening);
      restoreWindows?.();
      // A passive repaint only needs a baseline for later frames. Keep
      // the current baseline synchronous when a person owns the place.
      const afterFrame = !interaction && !act && !closingWriting && !typingField(document.activeElement);
      anchorWatch?.interaction.rebase({ afterFrame });
      rememberListAnchor();
    }
  };
  // A local submission may be the visible reading owner while it is absent
  // from canonical selectors. Nested paints and deliberate acts keep theirs.
  const result = !holdHeader && !interaction && !act && !anchorDepth && (!anchorActing || preserveReading) ? keepPendingSendPlace(list, paintHeld, {
    current: () => Boolean(registry && views && !registry.disposed && !retired && !topicUnavailable &&
      !authorityReviewPending() && views === sourceViews && listAccessEpoch === access),
    restore: restorePendingSendPlace, keepPageAnchor: true,
  }) : paintHeld();
  settleWritingPlace();
  return result;
}
// A connected feed entry can belong to a hidden dossier. The current root,
// or a message actually in a floating window, owns the arrival offer.
function inArrivalScope(id, item = views.messages.get(id)) {
  if (!singleDossier?.enabled || messageWindows?.isMoved(id)) return true;
  const root = item?.stack_position?.root_id ?? messageEntries.get(id)?.closest('.reply-stack')?.dataset.dossier ?? id;
  return root === singleDossier.root;
}
function pruneOffCenterArrivals() {
  let changed = false;
  for (const offers of [newAbove, newBelow, arrivalsForFeed]) {
    if (!offers) continue;
    for (const id of offers.keys()) {
      if (inArrivalScope(id)) continue;
      offers.delete(id);
      if (offers !== arrivalsForFeed) changed = true;
      if (offers === newBelow && newBelowJump?.id === id) newBelowJump = null;
    }
  }
  return changed;
}
function paintNewAbove() {
  const list = $('messages'), { trashed } = stackState(list);
  for (const id of newAbove) {
    const entry = messageEntries.get(id), item = views.messages.get(id);
    // Count retained arrival offers, not an estimate of current visibility.
    // Only activation measures its chosen card; passive paints need no scan.
    if (trashed?.has(id) || !entry?.isConnected || entry.dataset.id !== id || !item || item.id !== id || item.removal ||
        item.topic_id !== topic?.id || item.author_id === bootstrap.actor || !inArrivalScope(id, item)) newAbove.delete(id);
  }
  const count = newAboveCount();
  if (!newAboveButton && count) {
    newAboveButton = button('New above ↑', () => jumpToNewAbove(list));
    newAboveButton.className = 'new-above';
    newAboveButton.setAttribute('aria-label', 'Read new messages above');
    $('main').append(newAboveButton);
  }
  if (newAboveButton) {
    paintNewAboveLabel(count);
    const hidden = !count || list.hidden || retired || topicUnavailable || authorityReviewPending();
    if (newAboveButton.hidden !== hidden) newAboveButton.hidden = hidden;
    const left = `${Math.round(list.getBoundingClientRect().left)}px`;
    if (newAboveButton.style.left !== left) newAboveButton.style.left = left;
  }
}
function newAboveCount() {
  let count = 0;
  for (const id of newAbove) if (currentNewAbove(messageEntries.get(id))) count++;
  return count;
}

function paintNewAboveLabel(count = newAboveCount()) {
  const docked = newAboveButton.dataset?.arrivalDock !== undefined;
  const destination = docked && topicAgents ? ' in Feed' : '';
  const words = docked ? `↑ ${count} new${destination}` : `New above · ${count} ↑`;
  if (newAboveButton.textContent !== words) {
    newAboveButton.textContent = words;
    newAboveButton.setAttribute('aria-label', `Read ${count} new ${count === 1 ? 'message' : 'messages'} above${destination}`);
  }
}
function currentNewAbove(entry) {
  const id = entry?.dataset.id, message = views.messages.get(id);
  return entry?.isConnected && newAbove.has(id) && message && !message.removal &&
    (!preparedDossierOf(entry) || messageWindows?.isMoved(id)) &&
    message.topic_id === topic?.id && messageEntries.get(id) === entry && inArrivalScope(id, message);
}

function moveReleasedArrivalsBelow(list) {
  if (!newAbove.size) return;
  const state = stackState(list), top = readingFeedTop();
  for (const id of newAbove) {
    const entry = messageEntries.get(id);
    if (!currentNewAbove(entry) || state.waitingMembers?.has(id) || messageWindows?.isMoved(id)) continue;
    const root = entry.closest('.reply-stack')?.dataset.dossier;
    if (state.replyPlaces?.has(root)) continue;
    const { box } = arrivalPosition(id, views.messages.get(id), entry);
    if (!box.height || box.top < top - 1) continue;
    newAbove.delete(id);
    if (!newBelow.has(id)) newBelow.set(id, null);
  }
}

function jumpToNewAbove(list, requested = null) {
  const requestedId = requested?.dataset.id;
  const target = () => requestedId ? messageEntries.get(requestedId) : entries(list).find(currentNewAbove);
  if (retired || topicUnavailable || authorityReviewPending() || !list.isConnected || list.hidden || !currentNewAbove(target())) return;
  if (topicAgents && !closeTopicAgents(false)) return;
  const state = stackState(list);
  const holdsReleased = Boolean(state.deferredArrivalFolds?.size || state.replyPlaces?.size || state.replyLineHeld);
  if (holdsReleased) {
    recordFoldEnd?.();
    recordFoldEnd = null;
    releaseTopArrivals(false, true);
    roomy?.(); roomy = null;
    anchorHold = listEndHold = null;
  } else releaseTopArrivals();
  // Choose from the restored order. Hidden first messages were directly
  // ahead of the feed before their dossiers and released ranks were drawn.
  let entry = target();
  if (!currentNewAbove(entry)) return;
  const id = entry.dataset.id, currentTopic = topic, message = views.messages.get(id);
  if (messageWindows?.isMoved(id)) {
    if (focusWindowArrival(id, card => !retired && topic === currentTopic &&
        views.messages.get(id) === message && list.isConnected && !list.hidden &&
        cardIn(messageEntries.get(id)) === card)) {
      newAbove.delete(id);
      newBelow.delete(id);
      moveReleasedArrivalsBelow(list);
      paintNewAbove(); paintNewBelow();
    }
    return;
  }
  anchorHold = null;
  const revealed = reveal(entry, { landing: true });
  if (revealed) entry = revealed;
  const beforeLanding = entry.getBoundingClientRect(), header = feedViewportTop();
  const start = beforeLanding.top + window.scrollY, end = beforeLanding.bottom + window.scrollY;
  const viewport = window.visualViewport, bottom = viewport ? viewport.offsetTop + viewport.height : innerHeight;
  const destination = start >= header && end <= bottom ? 0 : Math.max(0, Math.round(start - header - 12));
  window.scrollTo({ top: destination, behavior: 'instant' });
  const card = opened(entry);
  card.focus({ preventScroll: true });
  const rect = entry.getBoundingClientRect();
  // Retire this arrival once the activation really reaches it. Native
  // scrolling may round the edge by a fraction of a CSS pixel.
  if (!retired && topic === currentTopic && views.messages.get(id) === message &&
      messageEntries.get(id) === entry && list.isConnected && !list.hidden &&
      entry.isConnected && drawn(list, id) && card.contains(document.activeElement) &&
      rect.top >= -1 && rect.top < innerHeight && rect.bottom > 0) {
    newAbove.delete(id);
    moveReleasedArrivalsBelow(list);
  }
  rememberListAnchor(holdsReleased);
  paintNewBelow();
}
const newBelow = new Map();
let newArrivalSightTimer = null;
let newBelowButton = null, recordFoldEnd = null, newBelowJump = null;
let recordArrivalSerial = 0;
let newBelowRoom = 0, newBelowTail = 0;
const feedDistance = () => Math.max(0, document.scrollingElement.scrollHeight - innerHeight - window.scrollY);
// Pins and the Feed Wheelhouse load after the dossier. Let their real
// height replace temporary space without dropping a bottom-only hold.
function holdFeedPanel(panel, paint, changingDepth = false) {
  const bounds = panel.getBoundingClientRect();
  const holdHeader = window.scrollY <= 0 || topicHeaderInView() || bounds.height > 0 && bounds.top < innerHeight &&
    (bounds.top >= 0 || changingDepth && bounds.bottom > 0);
  return keepListAnchor(() => {
    const owner = roomy;
    const result = paint();
    if (owner?.topRoom && owner === roomy && panel.getBoundingClientRect().height > bounds.height) {
      roomy();
      roomy = null;
    }
    return result;
  }, null, { incoming: true, holdHeader });
}

function topicHeaderInView() {
  const viewport = window.visualViewport, top = viewport?.offsetTop ?? 0;
  const bottom = top + (viewport?.height ?? innerHeight);
  const bar = desktopTopicBar?.bar;
  const headerParts = [$('main').querySelector(':scope > .topic-header'), $('topic-target'),
    bar?.hasAttribute('data-pinned') ? null : bar];
  return headerParts.some(node => {
    if (!node || node.hidden) return false;
    const box = node.getBoundingClientRect();
    return box.height > 0 && box.bottom > top && box.top < bottom;
  });
}

function holdFeedArrivals(list, ids) {
  if (!ids?.size || retired || topicUnavailable || authorityReviewPending() || list.hidden || list.inert) return false;
  const holdHeader = topicHeaderInView();
  const messages = views.messages;
  const incoming = new Set([...ids].filter(id => {
    const item = messages.get(id);
    return item && !item.removal && item.topic_id === topic.id && item.author_id !== bootstrap.actor && inArrivalScope(id, item);
  }));
  if (!incoming.size) return false;
  holdVisibleReplyPlaces(list, incoming, messages, id => messageEntries.get(id), bootstrap.actor, { includeOffscreen: holdHeader });
  if (holdHeader) {
    const { stacks, waiting } = stackState(list);
    const represented = new Set(stacks.map(stack => stack.dossier));
    for (const id of incoming) {
      const item = messages.get(id), root = item.stack_position?.root_id ?? item.reply_to ?? id;
      if (represented.has(root)) continue;
      waiting.add(root);
      if (eligibleAboveArrival(id)) newAbove.add(id);
    }
  }
  return holdHeader;
}

const eligibleAboveArrival = id => bootstrap.actor_kind !== 'human' || visitNew?.has(id);

function offerHeldRepliesAbove(list) {
  let changed = false;
  releaseReplyPlaces(list, { offscreen: true, offerAbove: id => {
    const item = views.messages.get(id);
    if (!item || item.removal || !messageEntries.get(id)?.isConnected || newAbove.has(id) || !eligibleAboveArrival(id)) return;
    if (!inArrivalScope(id, item)) return;
    newAbove.add(id);
    newBelow.delete(id);
    changed = true;
  } });
  if (changed) { paintNewAbove(); paintNewBelow(); }
}

const canFollowRecord = () => !topicAgents && !topicKnowledgeHost && document.visibilityState !== 'hidden' && !document.querySelector('dialog[open]') &&
  !typingField(document.activeElement) && !activeWritingPlace() && !topicHeaderInView();
const smoothRecord = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
const canJumpNew = list => !retired && !topicUnavailable && !authorityReviewPending() && list.isConnected &&
  !list.hidden && !list.inert && document.scrollingElement && !document.querySelector('dialog[open]');

function sightNewArrivals(visible) {
  if (!newBelow.size && newArrivalSightTimer === null) return;
  clearTimeout(newArrivalSightTimer);
  newArrivalSightTimer = null;
  const now = performance.now();
  let remaining = Infinity, changed = false;
  for (const [id, firstSeen] of newBelow) {
    if (!visible?.has(id) || newBelowJump) {
      if (firstSeen !== null) newBelow.set(id, null);
      continue;
    }
    const revision = revisionOf(views.messages.get(id));
    const sight = firstSeen?.revision === revision ? firstSeen : { revision, at: now };
    const left = 1000 - (now - sight.at);
    // The usual sighting pass checked the published revision and the
    // unobstructed viewport. Confirm again after it has stayed visible.
    if (left <= 0) {
      newBelow.delete(id);
      changed = true;
    } else {
      if (sight !== firstSeen) newBelow.set(id, sight);
      remaining = Math.min(remaining, left);
    }
  }
  if (Number.isFinite(remaining)) newArrivalSightTimer = setTimeout(noteRead, Math.ceil(remaining));
  if (changed) paintNewBelow();
}

function arrivalPosition(id, item, entry, measure = true) {
  const footprint = messageWindows?.placeholder(id) ?? entry;
  if (!measure) return { id, item, entry, anchor: footprint };
  let anchor = footprint, box = anchor.getBoundingClientRect();
  if (!box.height) {
    // A Record can fold an offered card after it arrived. Its section
    // still has a place in the feed, and the live entry can be revealed.
    anchor = footprint.closest('.reply-stack') ?? footprint;
    box = anchor.getBoundingClientRect();
  }
  return { id, item, entry, anchor, box, footprint };
}

function arrivalEarlier(left, right, useFootprint = false) {
  const a = useFootprint ? left.footprint : left.anchor;
  const b = useFootprint ? right.footprint : right.anchor;
  return a === b
    ? left.item.seq < right.item.seq
    : Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function nextNewArrival(list) {
  const onAgents = Boolean(topicAgents);
  const top = onAgents ? 0 : readingFeedTop();
  // Agents offers replies in Feed order without measuring its hidden cards.
  // The feed can end before the document does, and the dock changes the
  // document height. Use the feed's bottom edge to choose the direction.
  const atEnd = !onAgents && list.getBoundingClientRect().bottom <= innerHeight + 1;
  const human = bootstrap.actor_kind === 'human';
  const countsForReader = id => !human || visitNew?.has(id);
  const windows = !onAgents && messageWindows?.hasWindows ? messageWindows : null;
  let below, visible, above;
  let count = 0, inWindow = false, preparedBelow = 0;
  let first;
  const rememberFirst = (arrival, direction, upper = false) => {
    if (windows && (!first || arrivalEarlier(arrival, first.arrival, true))) first = { arrival, direction, upper };
  };
  for (const id of newBelow.keys()) {
    const entry = messageEntries.get(id), item = views.messages.get(id);
    const readingHere = newBelow.get(id)?.revision === revisionOf(item);
    if (!entry?.isConnected || !item || item.topic_id !== topic.id || item.removal || !countsForReader(id) ||
        !inArrivalScope(id, item) || !readingHere && cardRead(item)) {
      newBelow.delete(id);
      continue;
    }
    const moved = windows?.isMoved(id);
    if (preparedDossierOf(entry) && !moved) { preparedBelow++; continue; }
    if (onAgents && newAbove.has(id)) continue;
    if (moved) inWindow = true;
    count++;
    const arrival = arrivalPosition(id, item, entry, !onAgents), { box } = arrival;
    const isAbove = !onAgents && (atEnd || box.top < top - 1 || moved && box.top < innerHeight);
    rememberFirst(arrival, isAbove ? 'above' : 'below');
    if (isAbove) {
      if (!above || !arrivalEarlier(arrival, above)) above = arrival;
    } else if (onAgents || box.bottom > innerHeight) {
      if (!below || arrivalEarlier(arrival, below)) below = arrival;
    } else if (!visible || arrivalEarlier(arrival, visible)) visible = arrival;
  }
  const windowAbove = windows && [...newAbove].some(id => windows.isMoved(id));
  if (onAgents || (below || visible) && !inWindow && !windowAbove)
    return { arrival: below ?? visible, direction: 'below', count };
  let combined = 0, merged = false, upper = false;
  if (above || inWindow || windowAbove || $('main').hasAttribute('data-arrivals-merged')) {
    for (const id of newAbove) {
      const entry = messageEntries.get(id), item = views.messages.get(id);
      if (!entry?.isConnected || !item || item.topic_id !== topic.id || item.removal || !countsForReader(id) ||
          preparedDossierOf(entry) && !windows?.isMoved(id)) continue;
      if (!inArrivalScope(id, item)) continue;
      merged = true;
      if (!newBelow.has(id)) combined++;
      const arrival = arrivalPosition(id, item, entry);
      rememberFirst(arrival, 'above', true);
      if (!above || arrivalEarlier(above, arrival)) {
        above = arrival;
        upper = true;
      }
    }
  }
  if (inWindow || windowAbove) {
    // Each window card keeps its reading position in the feed by its reference.
    return { ...first, count: newBelow.size - preparedBelow + combined, merged };
  }
  return { arrival: above, direction: 'above', count: newBelow.size - preparedBelow + combined, merged, upper };
}

function setNewArrivalRoom(room) {
  if (room === newBelowRoom && !newBelowTail && !newBelowJump) return;
  const main = $('main'), limit = document.scrollingElement.scrollHeight - innerHeight;
  const held = Math.max(window.scrollY, newBelowJump?.destination ?? 0);
  // Transfer only the space still needed to hold the page offset to its
  // end. The gap next to the composer closes immediately.
  const tail = Math.max(0, Math.ceil(held - limit + newBelowTail + newBelowRoom - room));
  if (tail !== newBelowTail) {
    if (tail) main.style.setProperty('--arrival-tail', `${tail}px`);
    else main.style.removeProperty('--arrival-tail');
    newBelowTail = tail;
  }
  if (room !== newBelowRoom) {
    if (room) main.style.setProperty('--arrival-room', `${room}px`);
    else main.style.removeProperty('--arrival-room');
    newBelowRoom = room;
  }
}

function arrivalFocused(card, body, top) {
  const box = card.getBoundingClientRect();
  return box.height > 0 && box.top >= top - 1 && card.contains(document.activeElement) &&
    screenExposes({ left: box.left, right: box.right, top: box.top, bottom: box.top + 1, height: 1 },
      body, floatingReadingPanels(), top);
}

function focusWindowArrival(id, current) {
  const card = messageWindows.land(id);
  const body = card?.closest('.message-window-body');
  if (!body || !current(card)) return false;
  card.focus({ preventScroll: true });
  lightWaitingCard(card);
  const top = Math.max(0, body.getBoundingClientRect().top + body.clientTop);
  return current(card) && arrivalFocused(card, body, top);
}

function jumpToNewArrival(list) {
  if (!canJumpNew(list)) return;
  const { arrival, merged, upper } = nextNewArrival(list);
  if (!arrival) { paintNewBelow(); return; }
  if (topicAgents && !closeTopicAgents(false)) return;
  if (upper) {
    jumpToNewAbove(list, arrival.entry);
    if (!newAbove.has(arrival.id)) newBelow.delete(arrival.id);
    paintNewBelow();
    return;
  }
  const { id, item, entry } = arrival;
  const clearArrival = () => {
    newBelow.delete(id);
    if (newAbove.delete(id)) paintNewAbove();
  };
  const source = views, gesture = readingGesture, serial = ++landingSerial, revision = revisionOf(item);
  const current = () => {
    const latest = source.messages.get(id);
    return views === source && readingGesture === gesture && landingSerial === serial && canJumpNew(list) &&
      latest?.id === id && latest.seq === item.seq && !latest.removal && revisionOf(latest) === revision &&
      inArrivalScope(id, latest);
  };
  const currentCard = card => {
    const present = messageEntries.get(id);
    return current() && present?.isConnected && cardIn(present) === card &&
      (!preparedDossierOf(present) || messageWindows?.isMoved(id));
  };
  if (messageWindows?.isMoved(id)) {
    if (focusWindowArrival(id, currentCard)) clearArrival();
    paintNewBelow();
    return;
  }
  recordFoldEnd?.();
  recordFoldEnd = null;
  releaseTopArrivals();
  rememberListAnchor(true);
  const folded = !drawn(list, id) || !entry.getClientRects().length;
  const openDossier = entry.closest('.reply-stack')?.dataset.fold === 'open';
  reveal(entry, { full: true, landing: true, record: openDossier && folded, loadCoverHistory: false });
  // Revealing the target can replace its compact projection with a whole card.
  const card = opened(messageEntries.get(id));
  if (!card || !currentCard(card) || !list.contains(card) || !card.getClientRects().length) return;
  // When the last directional offer clears, New above returns to its
  // normal spot. Leave clearance for it if the reader has both offers.
  const edge = feedViewportTop();
  const upperRoom = !merged && newBelow.size === 1 && newAboveButton && !newAboveButton.hidden
    ? 12 + newAboveButton.getBoundingClientRect().height : 0;
  const destination = Math.max(0, Math.round(window.scrollY + card.getBoundingClientRect().top - edge - upperRoom - 12));
  const jump = { id, destination };
  newBelowJump = jump;
  sightNewArrivals();
  setNewArrivalRoom(newBelowRoom);
  card.focus({ preventScroll: true });
  window.scrollTo({ top: destination, behavior: smoothRecord() });
  let began;
  const settle = now => {
    if (newBelowJump !== jump) return;
    began ??= now;
    if (currentCard(card) && list.contains(card) && drawn(list, id)) {
      if (Math.abs(window.scrollY - destination) <= 1 && arrivalFocused(card, null, readingFeedTop())) {
        clearArrival();
      } else if (now - began < 1000) {
        requestAnimationFrame(settle);
        return;
      }
    }
    newBelowJump = null;
    paintNewBelow();
    noteRead();
  };
  settle(performance.now());
}

function paintNewBelow() {
  if (!newBelowButton && !newBelow.size) return;
  const list = $('messages'), main = $('main');
  const available = canJumpNew(list) && (newBelow.size || main.hasAttribute('data-arrivals-merged'));
  const { arrival, direction, count, merged } = available ? nextNewArrival(list) : {};
  if (!newBelowButton && arrival) {
    newBelowButton = button('', () => jumpToNewArrival(list));
    newBelowButton.className = 'new-below';
    $('main').append(newBelowButton);
  }
  if (!newBelowButton) return;
  const label = `${direction === 'above' ? '↑' : '↓'} ${count} new${topicAgents ? ' in Feed' : ''}`;
  if (arrival && newBelowButton.textContent !== label) {
    newBelowButton.textContent = label;
    const location = topicAgents ? 'in Feed' : direction;
    newBelowButton.setAttribute('aria-label', `Read ${count} new ${count === 1 ? 'message' : 'messages'} ${location}`);
  }
  const hidden = !arrival;
  if (newBelowButton.hidden !== hidden) newBelowButton.hidden = hidden;
  if (main.hasAttribute('data-arrivals-merged') !== Boolean(merged)) {
    main.toggleAttribute('data-arrivals-merged', Boolean(merged));
  }
  const docked = !merged && !hidden && Boolean(newAboveButton && !newAboveButton.hidden);
  if (main.hasAttribute('data-arrivals-docked') !== docked) {
    main.toggleAttribute('data-arrivals-docked', docked);
    if (newAboveButton) {
      newAboveButton.toggleAttribute('data-arrival-dock', docked);
      paintNewAboveLabel();
    }
  }
  if (!hidden) {
    let center;
    if (topicAgents) {
      const css = getComputedStyle(main), inset = parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
      center = main.getBoundingClientRect().left + main.clientLeft + (main.clientWidth + inset) / 2;
    } else {
      const column = list.getBoundingClientRect();
      center = column.left + column.width / 2;
    }
    const lower = newBelowButton.getBoundingClientRect();
    let offset = 0;
    if (docked) {
      const upper = newAboveButton.getBoundingClientRect();
      const left = `${Math.round(center - (lower.width + 8) / 2)}px`;
      if (main.style.getPropertyValue('--arrival-above-left') !== left) main.style.setProperty('--arrival-above-left', left);
      offset = (upper.width + 8) / 2;
    }
    const left = `${Math.round(center + offset)}px`;
    if (newBelowButton.style.left !== left) newBelowButton.style.left = left;
    const gap = parseFloat(getComputedStyle(document.documentElement).fontSize) * .75;
    setNewArrivalRoom(topicAgents ? 0 : Math.ceil(lower.height + gap));
    const composerTop = topicAgents ? 0 : $('inline-composer').getBoundingClientRect().top;
    const inset = composerTop >= lower.height + gap && composerTop < innerHeight
      ? `${Math.round(innerHeight - composerTop + gap)}px` : '';
    if (main.style.getPropertyValue('--arrival-inset') !== inset) main.style.setProperty('--arrival-inset', inset);
  } else if (document.scrollingElement) setNewArrivalRoom(0);
  forYouWindow?.place();
}

function newArrivalDockBounds() {
  if (!newBelowButton || newBelowButton.hidden) return null;
  const lower = newBelowButton.getBoundingClientRect();
  if (!$('main').hasAttribute('data-arrivals-docked')) return lower;
  const upper = newAboveButton.getBoundingClientRect();
  return { left: Math.min(upper.left, lower.left), right: Math.max(upper.right, lower.right),
    top: Math.min(upper.top, lower.top) };
}

function followRecordArrival(entry, { current, interrupted, offerBelow }) {
  const clearance = desktopTopicBar?.visible ? feedViewportTop() : 0;
  let destination, began, landed, previousY, movedAt;
  const follow = now => {
    if (!current()) return;
    if (interrupted() || !entry.isConnected || !canFollowRecord()) {
      offerBelow();
      return;
    }
    began ??= now;
    const box = entry.getBoundingClientRect(), y = window.scrollY;
    if (y !== previousY) { previousY = y; movedAt = now; }
    const delta = Math.min(box.bottom - innerHeight, box.top - clearance - 12);
    const limit = document.scrollingElement.scrollHeight - innerHeight;
    const target = Math.max(0, Math.min(limit, Math.round(y + delta)));
    const tall = box.height > innerHeight - clearance;
    const visible = box.top >= clearance - 1 &&
      (tall ? box.top <= clearance + 13 : box.bottom <= innerHeight + 1);
    if (messageWindows?.hasWindows) {
      const offset = visible ? 0 : y - target;
      const projected = { left: box.left, right: box.right, height: box.height, top: box.top + offset, bottom: box.bottom + offset };
      if (!screenExposes(projected, null, messageWindows.readingPanels(), clearance)) {
        if (destination !== undefined) window.scrollTo({ top: y, behavior: 'instant' });
        offerBelow(entry);
        return;
      }
    }
    if (visible) landed ??= now;
    else {
      landed = undefined;
      if (target !== Math.round(y) && (target !== destination || now - movedAt > 100)) {
        destination = target;
        movedAt = now;
        window.scrollTo({ top: target, behavior: smoothRecord() });
      }
    }
    // The arrival can first be a short preview and expand after it is read.
    if (now - (landed ?? now) < 180 && now - began < 1000) requestAnimationFrame(follow);
    else if (landed === undefined) offerBelow();
  };
  requestAnimationFrame(follow);
}

function neighboringDossiers(section, side) {
  const neighbors = [];
  for (let row = section[side]; row; row = row[side]) {
    if (row.matches('.reply-stack')) neighbors.push(row);
  }
  return neighbors;
}

function captureActOpening(list, interaction, ids) {
  const roots = [];
  const { sections: placed } = stackState(list);
  const sections = ids === true ? list.querySelectorAll(':scope > .reply-stack[data-unframed=true]')
    : ids.map(id => placed.get(id));
  let messages;
  for (const section of sections) {
    if (section?.dataset.unframed !== 'true') continue;
    messages ??= feedMessages();
    const head = messages.get(section.dataset.stack);
    if (!head) continue;
    const stack = { head, replies: [] };
    if (stackName(stack)?.text || stackCover(stack, { alone: true })) roots.push(head.id);
  }
  return roots.length ? captureOpeningFrame(roots, interaction) : null;
}

function captureOpeningFrame(roots, interaction) {
  const landing = savedDossierHold;
  if (actedListCard(listActAnchor) || landing && landing.serial === landingSerial &&
      Math.abs(landing.y - window.scrollY) <= 1 && dossierSection(landing.root)) return null;
  const top = feedViewportTop(), middle = (top + innerHeight) / 2;
  let nearest = null;
  for (const id of roots) {
    const entry = messageEntries.get(id), card = cardIn(entry), section = card?.closest('.reply-stack[data-unframed=true]');
    if (!section || card.hidden || interaction && (interaction.node !== card || interaction.selection)) continue;
    if (!interaction) {
      const rect = card.getBoundingClientRect();
      const crossesMiddle = rect.top <= middle + 1 && rect.bottom >= middle - 1;
      if (!crossesMiddle && !(rect.top >= top && rect.bottom <= innerHeight && firstInView() === entry)) continue;
    }
    const parts = card.querySelectorAll(':scope > .message-preview .md-block, :scope > .card-images .card-image');
    for (const part of parts) {
      const box = part.getBoundingClientRect();
      if (!box.height || box.bottom <= top || box.top >= innerHeight) continue;
      const distance = Math.abs((Math.max(top, box.top) + Math.min(innerHeight, box.bottom) - top - innerHeight) / 2);
      if (!nearest || distance < nearest.distance) nearest = { section, part, distance, top: box.top };
    }
  }
  return nearest && { ...nearest, list: nearest.section.parentElement,
    before: neighboringDossiers(nearest.section, 'previousElementSibling'),
    after: neighboringDossiers(nearest.section, 'nextElementSibling') };
}

function restoreOpeningFrame(frame) {
  // A dossier whose order changed is still owned by the feed. Keep only the
  // reading point displaced by drawing a new frame in its existing place.
  const box = frame?.part.getClientRects()[0];
  if (!box?.height || frame.section.parentElement !== frame.list ||
      frame.scroll !== undefined && frame.scroll !== window.scrollY ||
      frame.section.dataset.unframed !== 'false') return false;
  if (frame.scroll === undefined) {
    const present = row => row.parentElement === frame.list;
    const earlier = frame.before.find(present), later = frame.after.find(present);
    if (earlier && !(earlier.compareDocumentPosition(frame.section) & Node.DOCUMENT_POSITION_FOLLOWING) ||
        later && !(frame.section.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
  }
  const delta = box.top - frame.top;
  if (Math.abs(delta) >= .5) {
    const port = document.scrollingElement;
    if (delta > 0 && window.scrollY + Math.round(delta) > port.scrollHeight - port.clientHeight) {
      holdRoom(frame.list, frame.part, frame.top, undefined, true, true);
    }
    window.scrollBy({ top: Math.round(delta), behavior: 'instant' });
    if (roomy) roomy.scrollY = window.scrollY;
  }
  frame.scroll = window.scrollY;
  return Math.abs(frame.part.getBoundingClientRect().top - frame.top) <= 1;
}

function beforeRecordArrival(ids, interaction = null, holdHeader = false) {
  recordFoldEnd?.();
  recordFoldEnd = null;
  const list = $('messages'), state = stackState(list), source = views, gesture = readingGesture, roots = new Set();
  for (const id of ids) {
    const item = views.messages.get(id);
    if (item?.stack_position?.root_id) roots.add(item.stack_position.root_id);
  }
  let before = null;
  const visible = new Map();
  for (const root of roots) {
    const section = state.sections?.get(root);
    if (!section || !replyPlaceVisible(list, section) || state.deferredArrivalFolds.has(root)) continue;
    const { top } = section.getBoundingClientRect();
    const stack = state.stacks.find(stack => stack.id === root);
    if (!stack) continue;
    visible.set(root, {
      top,
      arrival: state.arrivalFolds.get(root),
      runs: state.openRuns.get(root),
      exchanges: state.exchangeViews.get(root),
      recordOpen: state.recordOpen.has(root),
      peeks: [stack.head, ...stack.replies].map(item => item.id).filter(id => state.peeked.has(id)),
    });
  }
  if ((!interaction && !holdHeader) || visible.size) {
    const candidates = [...list.querySelectorAll('[data-id][data-seq], .dossier-cover, .stack-earlier')]
      .filter(node => !node.closest('[hidden], .record-fold-space') &&
        (node.dataset.id === undefined || messageEntries.get(node.dataset.id) === node));
    before = captureRecordFolds(list, entries(list), candidates, roots, {
      motion: !interaction && !holdHeader, preferred: state.replyLineHeld,
    });
  }
  return { ids, before, visible, interaction, holdHeader, top: interaction?.node.getBoundingClientRect().top,
    roots, source, gesture, opening: holdHeader ? null : captureOpeningFrame(roots, interaction),
    nearBottom: !holdHeader && !interaction && !state.replyLineHeld && feedDistance() <= 120,
    prior: new Set([...roots].flatMap(id => [...state.arrivalFolds.get(id)?.ids ?? []])) };
}

function newlyFoldedRecord(saved, state) {
  const folded = new Set();
  for (const root of saved.roots) for (const id of state.arrivalFolds.get(root)?.ids ?? []) {
    if (!saved.prior.has(id)) folded.add(id);
  }
  return folded;
}

function deferRecordFolds(saved) {
  if (!saved.before || !saved.visible.size) return;
  const { list } = saved.before, state = stackState(list);
  const folded = newlyFoldedRecord(saved, state);
  if (!folded.size) return;
  const anchor = saved.interaction ? { node: saved.interaction.node, top: saved.top } : recordFoldAnchor(saved.before, folded);
  if (anchor?.node.getClientRects().length) {
    // The feed has already kept header arrivals out of the visible order.
    // A visible header also owns the scroll position during a Record fold.
    const top = anchor.node.getBoundingClientRect().top;
    const minimum = saved.holdHeader ? anchor.top : anchor.top - window.scrollY;
    if (top >= minimum - .5) return;
  }

  // Try the natural layout inside the anchored paint. Roll back a visible
  // fold that would run out of scroll range before the browser can draw it.
  const restore = (map, root, value) => value === undefined ? map.delete(root) : map.set(root, value);
  let changed = false;
  for (const [root, previous] of saved.visible) {
    if (anchor && previous.top > anchor.top) continue;
    const fold = state.arrivalFolds.get(root);
    if (!fold || ![...fold.ids].some(id => folded.has(id))) continue;
    state.deferredArrivalFolds.set(root, fold);
    restore(state.arrivalFolds, root, previous.arrival);
    restore(state.openRuns, root, previous.runs);
    restore(state.exchangeViews, root, previous.exchanges);
    if (previous.recordOpen) state.recordOpen.add(root);
    for (const id of previous.peeks) state.peeked.add(id);
    changed = true;
  }
  if (changed) feedOf().arrange();
}

function deferredRecordRoots(list, { offscreen = false } = {}) {
  const state = stackState(list);
  const roots = [...state.deferredArrivalFolds?.keys() ?? []];
  if (!offscreen || !roots.length) return roots;
  // Text can remain selected after its dossier leaves the viewport.
  const selection = list.ownerDocument.getSelection();
  return roots.filter(root => {
    const section = state.sections.get(root);
    return !replyPlaceVisible(list, section) &&
      !(section && selection?.isCollapsed === false && selection.containsNode(section, true));
  });
}

function applyDeferredRecordFolds(list, roots) {
  const state = stackState(list);
  for (const root of roots) {
    const fold = state.deferredArrivalFolds.get(root);
    state.deferredArrivalFolds.delete(root);
    if (state.sections.has(root)) state.arrivalFolds.set(root, fold);
  }
}

function afterRecordArrival(saved) {
  // A returning dossier can move the last arrival. Its queued glide must
  // not chase that older card and scroll the current reading place away.
  const serial = ++recordArrivalSerial;
  const list = $('messages'), state = stackState(list);
  const folded = newlyFoldedRecord(saved, state);
  const current = () => !retired && list.isConnected && !list.hidden && !topicUnavailable &&
    !authorityReviewPending() && views === saved.source;
  const interrupted = () => readingGesture !== saved.gesture;
  const untouched = () => current() && !interrupted();
  const preferred = saved.before?.preferred?.node;
  const lineOwnsFold = folded.size && preferred && state.replyLineHeld === preferred;
  const openingHeld = !lineOwnsFold && untouched() && restoreOpeningFrame(saved.opening);
  const feedArrivals = [];
  for (const id of saved.ids) {
    const item = views.messages.get(id), entry = messageEntries.get(id);
    if (!item || item.author_id === bootstrap.actor || !entry?.isConnected || !inArrivalScope(id, item)) continue;
    if (bootstrap.actor_kind === 'human' && !visitNew?.has(id)) continue;
    if (messageWindows?.isMoved(id)) {
      // An ordinary arrival in the same paint can auto-follow. Window
      // arrivals still need a feed offer while that thread stays folded.
      if (!newAbove.has(id) && !newBelow.has(id) && dossierForYou(item)) newBelow.set(id, null);
    } else if (drawn(list, id)) feedArrivals.push(entry);
  }
  const newest = feedArrivals.sort((a, b) => Number(b.dataset.seq) - Number(a.dataset.seq))[0];
  const follow = Boolean(!openingHeld && saved.nearBottom && untouched() && newest && canFollowRecord());
  const offerBelow = (covered = null) => {
    if (!current()) return;
    for (const entry of feedArrivals) {
      const id = entry.dataset.id;
      if (newAbove.has(id) || messageEntries.get(id) !== entry || !list.contains(entry) || !drawn(list, id)) continue;
      if (topicAgents || entry === covered || entry.getBoundingClientRect().bottom > innerHeight) {
        if (!newBelow.has(id)) newBelow.set(id, null);
      }
    }
    paintNewBelow();
  };
  const finishArrival = completed => {
    if (follow && completed && untouched() && newest.isConnected && canFollowRecord()) {
      anchorHold = listEndHold = null;
      roomy?.();
      roomy = null;
      followRecordArrival(newest, { current, interrupted: () => interrupted() || serial !== recordArrivalSerial, offerBelow });
      paintNewBelow();
    } else offerBelow();
  };
  if (folded.size && saved.before && !saved.interaction && !saved.holdHeader) {
    anchorHold = null;
    if (preferred && state.replyLineHeld !== preferred) saved.before.preferred = null;
    const ownsFold = () => current() && (!saved.before.preferred || state.replyLineHeld === preferred);
    recordFoldEnd = animateRecordFolds(saved.before, folded, (node, top) => {
      const writing = activeWritingPlace();
      if (writing && !writing.body) {
        settleWritingPlace();
        return;
      }
      if (openingHeld && !interrupted()) { restoreOpeningFrame(saved.opening); return; }
      const delta = node.getBoundingClientRect().top - top;
      if (Math.abs(delta) >= .5) window.scrollBy({ top: Math.round(delta), behavior: 'instant' });
      if (roomy) roomy.scrollY = window.scrollY;
    }, ownsFold, interrupted, completed => {
      recordFoldEnd = null;
      if (follow) finishArrival(completed);
    });
  }
  if (!recordFoldEnd || !follow) finishArrival(true);
}
function watchListAnchor() {
  anchorWatch?.stop();
  const list = $('messages'), main = $('main'), observed = new Set();
  const interaction = trackInteractionLayout(document.scrollingElement, {
    target: () => feedInteraction(list),
    // A resting field can become modal before the next gesture rebases it.
    enabled: () => !retired && !list.hidden && !topicUnavailable && !authorityReviewPending() && !anchorDepth &&
      !$('new-message-sheet').open,
    restore: place => {
      if (!place.writing && topicHeaderInView()) return;
      const delta = holdRoom(list, place.node, place.top, place.position, true, true);
      const y = window.scrollY, wanted = y + delta;
      window.scrollBy({ top: (Number.isInteger(y) ? Math.round(wanted) : wanted) - y, behavior: 'instant' });
      if (roomy) roomy.scrollY = window.scrollY;
    },
  });
  let observedFrame = 0, feedHoldRest = null, cancelCenterSettle = null;
  const settleFeedHolds = () => {
    feedHoldRest = null;
    if (!canJumpNew(list)) return;
    if (pressHold.down || anchorDepth || anchorActing) { scheduleFeedHolds(); return; }
    // The header or cover owns the reading position while it is visible.
    // Offer the arrivals in their held dossiers without compensating the page.
    if (topicHeaderInView()) { offerHeldRepliesAbove(list); return; }
    releaseTopArrivals(true, true);
  };
  const scheduleFeedHolds = () => {
    const state = stackState(list);
    if (!state.waiting?.size && !state.replyPlaces?.size && !state.replyLineHeld && !state.deferredArrivalFolds?.size) return;
    window.clearTimeout(feedHoldRest);
    feedHoldRest = window.setTimeout(settleFeedHolds, 150);
  };
  const settle = () => {
    if (retired || anchorDepth || anchorActing) return;
    if (stackFeed?.singleDossierWorkflow?.defer('anchor', settle)) return;
    if (stackFeed?.centerFramePending) {
      // The center has already landed at its reading anchor. Let it draw
      // before checking the whole feed's arrivals and writing room again.
      if (!cancelCenterSettle) {
        cancelCenterSettle = afterPaint(window, () => () => {
          cancelCenterSettle = null;
          if (anchorWatch?.interaction === interaction) settle();
        });
      }
      return;
    }
    // A deliberate action or a visible Feed can already have settled this layout.
    if (observedFrame) {
      cancelAnimationFrame(observedFrame);
      observedFrame = 0;
    }
    writingPlaceScrolled();
    const saved = anchorHold;
    const changed = saved ? arrivalLayoutChanged(saved) : null;
    if (changed) restoreListAnchor(saved);
    else if (changed === null) anchorHold = null;
    rememberListAnchor();
    trimWritingRooms();
    settleWritingPlace();
    paintNewBelow();
    if (feedHoldRest === null) scheduleFeedHolds();
  };
  const observedLayout = () => {
    if (!topicAgents) return settle();
    // While Feed is hidden, roster and rail paints can produce several
    // observer rounds together. Give the arrival controls one pass per frame.
    if (!observedFrame) observedFrame = requestAnimationFrame(() => {
      observedFrame = 0;
      settle();
    });
  };
  const sizes = new ResizeObserver(() => {
    interaction.settle();
    if (anchorWatch?.interaction === interaction && anchorWatch.resume) {
      const place = anchorWatch.resume;
      anchorWatch.resume = null;
      if (!retired && !topicUnavailable && !authorityReviewPending() && !list.hidden && !roomy &&
          place.serial === landingSerial && place.gesture === readingGesture && place.y === window.scrollY &&
          list.contains(place.anchor) && place.anchor.getClientRects().length) {
        landDossierAnchor(list, place.anchor, place.top, true);
        if (savedDossierHold?.saved && savedDossierHold.serial === landingSerial) {
          savedDossierHold.y = window.scrollY;
          savedDossierHold.offset = place.anchor.getBoundingClientRect().top;
        }
      }
    }
    observedLayout();
    settleFeedAddress();
  });
  sizes.observe(main);
  sizes.observe(list);
  const stopFlowSizes = observeFlowChildren(list, {
    observe: (node, options) => sizes.observe(node, options),
    unobserve: node => { if (!observed.has(node)) sizes.unobserve(node); },
  });
  const observe = () => {
    const wanted = new Set([...anchorHold?.arrivalOwners?.keys() ?? []].filter(node => node.parentElement !== list));
    for (const node of observed) if (!wanted.has(node)) {
      if (node.parentElement !== list) sizes.unobserve(node);
      observed.delete(node);
    }
    for (const node of wanted) if (!observed.has(node)) { sizes.observe(node); observed.add(node); }
  };
  // A mutation alone says nothing about position. Focus styling and the
  // arrival paint itself can produce records without changing geometry.
  const mutations = new MutationObserver(observedLayout);
  mutations.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
  const scrolled = event => {
    if (anchorDepth) return;
    // Own compensation's delayed event already has the saved y. Any changed
    // page offset or nested scroller invalidates; a scroll handler never restores.
    const nested = event?.target && event.target !== document && event.target !== window;
    writingPlaceScrolled(event?.target);
    if (!nested) {
      clearScrolledRoom();
      scheduleFeedHolds();
    }
    if (anchorHold?.y !== window.scrollY || nested) anchorHold = null;
    if (listEndHold?.y !== window.scrollY || nested) listEndHold = null;
    if (stackFeed?.centerFramePending) { settle(); return; }
    rememberListAnchor();
    trimWritingRooms();
    paintNewBelow();
  };
  // Capture before handlers and accept their final layout before paint.
  // A frame callback also covers handlers that stop the event's bubbling.
  let actionFrame = 0;
  const acted = event => {
    noteReaderScroll(event);
    anchorActing = true;
    // This owner only records the action frame. Each deliberate destination
    // releases its arrivals itself; writing and card acts keep them hidden.
    if (!actionFrame) actionFrame = requestAnimationFrame(() => {
      clearScrolledRoom();
      scrollIntent = null;
      actionFrame = 0; anchorActing = false; settle();
    });
  };
  const acts = ['pointerdown', 'click', 'keydown', 'input', 'wheel', 'touchstart', 'touchmove', 'touchend'];
  for (const kind of acts) document.addEventListener(kind, acted, true);
  window.addEventListener('scroll', scrolled, { passive: true });
  main.addEventListener('scroll', scrolled, { capture: true, passive: true });
  const resized = () => { acted(); scheduleFeedHolds(); };
  window.addEventListener('resize', resized);
  window.visualViewport?.addEventListener('resize', writingViewportResized);
  window.visualViewport?.addEventListener('resize', scheduleFeedHolds);
  window.visualViewport?.addEventListener('scroll', scheduleFeedHolds, { passive: true });
  document.addEventListener('load', settleWritingPlace, true);
  anchorWatch = { interaction, mutations, observe, stop: () => {
    recordFoldEnd?.(); recordFoldEnd = null;
    newBelow.clear(); newBelowJump = null;
    if (newArrivalSightTimer !== null) { clearTimeout(newArrivalSightTimer); newArrivalSightTimer = null; }
    if (newBelowButton) {
      newBelowButton.remove(); newBelowButton = null;
      main.removeAttribute('data-arrivals-docked');
      main.removeAttribute('data-arrivals-merged');
      newAboveButton?.removeAttribute('data-arrival-dock');
      for (const name of ['--arrival-room', '--arrival-tail', '--arrival-inset', '--arrival-above-left']) main.style.removeProperty(name);
      newBelowRoom = newBelowTail = 0;
    }
    roomy?.(); roomy = null;
    interaction.stop(); stopFlowSizes(); mutations.disconnect(); sizes.disconnect();
    cancelCenterSettle?.();
    cancelCenterSettle = null;
    if (actionFrame) cancelAnimationFrame(actionFrame);
    if (observedFrame) cancelAnimationFrame(observedFrame);
    if (feedHoldRest !== null) window.clearTimeout(feedHoldRest);
    const state = stackState(list);
    state.replyPlaces?.clear();
    state.deferredArrivalFolds?.clear();
    state.replyLineHeld = null;
    scrollIntent = null;
    anchorActing = false; anchorHold = null; listEndHold = null;
    clearWritingPlace();
    trimWritingRooms(true);
    for (const kind of acts) document.removeEventListener(kind, acted, true);
    window.removeEventListener('scroll', scrolled); window.removeEventListener('resize', resized);
    window.visualViewport?.removeEventListener('resize', writingViewportResized);
    window.visualViewport?.removeEventListener('resize', scheduleFeedHolds);
    window.visualViewport?.removeEventListener('scroll', scheduleFeedHolds);
    document.removeEventListener('load', settleWritingPlace, true);
    main.removeEventListener('scroll', scrolled, true);
  } };
  observe(); rememberListAnchor();
}
// How far the page scrolls to put hold back where it was (top). Where what is
// drawn above it shrank by more than the page is scrolled (a reply taking the
// place of a taller one, docs/reply-stacks.md), no scroll can: the page's top
// would cut it short. Then the list keeps the rest as room between what changed
// and the writing, so the writing stays exactly where it was (item 363): just
// above the New message composer resting among the messages (item 465, the
// sheet's --hold-room, aim.css), at the list's top for a card, or at the
// list's end for a hold below it. The
// next hold gives that room back, and keeps only what it needs.
function holdRoom(list, hold, top, position = () => hold.getBoundingClientRect().top, acted = false, retainRoom = false,
  { naturalLimit = false, folding = null, coverRoom = false, closeAtTop = false } = {}) {
  const moved = position() - top;
  if (naturalLimit || (closeAtTop && window.scrollY + moved < 0)) return moved;
  let previous = retainRoom ? roomy : null;
  const keep = (room, side, padding, wantedEnd = 0) => {
    const retained = previous;
    const before = room.style.getPropertyValue(side), priority = room.style.getPropertyPriority(side);
    const set = value => room.style.setProperty(side, `${value}px`);
    set(padding);
    if (acted && side === 'padding-top') {
      // Top padding can also uncollapse a margin. Measure that space before
      // asking the short page to scroll back to the acted card.
      const excess = window.scrollY + position() - top;
      if (excess > .5 && excess < short) set(padding - excess);
    }
    if (wantedEnd > 0 && wantedEnd > document.documentElement.scrollHeight - innerHeight + .5) {
      // A short page can absorb some padding before it scrolls at all.
      const probe = padding + innerHeight;
      set(probe);
      set(probe + wantedEnd - (document.documentElement.scrollHeight - innerHeight));
    }
    // The added space includes any uncollapsed margin, but excludes padding
    // already owned by an earlier hold. Measure while the card is still here.
    let added = side === 'padding-top' ? position() - top - moved : 0;
    let installed = room.style.getPropertyValue(side);
    const installedPriority = room.style.getPropertyPriority(side);
    const release = scroll => {
      if (roomy !== release || room.style.getPropertyValue(side) !== installed ||
          room.style.getPropertyPriority(side) !== installedPriority) return;
      // Releasing all the bottom space on the first small scroll would
      // clamp the page straight to the new end. Wait until it is in range.
      if (scroll && release.coverRange && scroll.y > release.coverRange.end + .5) {
        release.scrollY = scroll.y;
        return release;
      }
      if (scroll && added > 0) {
        if (scroll.y < added - .5) {
          // Only shed what the reader has scrolled past. Keep the margin
          // uncollapsed until there is room to give it back as well.
          const padding = parseFloat(installed);
          const consumed = Math.min(scroll.y, padding - 1);
          if (consumed > 0) {
            set(padding - consumed);
            installed = room.style.getPropertyValue(side);
            added -= consumed;
            release.topRoom -= consumed;
            scroll.y -= consumed;
          }
          release.keepTop = true;
          return release;
        }
        scroll.y = Math.max(0, scroll.y - added);
      }
      if (before) room.style.setProperty(side, before, priority);
      else room.style.removeProperty(side);
      if (retained) { roomy = retained; return retained(scroll); }
    };
    // Track only space this chain owns, including any uncollapsed margin.
    release.topRoom = (retained?.topRoom ?? 0) + added;
    release.folding = folding;
    release.keepTop = retained?.keepTop || Boolean(folding && added > 0);
    release.scrollY = window.scrollY;
    release.field = typingField(hold) ? hold : null;
    roomy = previous = release;
  };
  const short = -(window.scrollY + moved);
  // An acted card can cross More or move to either end. Supply only the
  // scroll range missing at that end, through the same temporary-room owner.
  if (acted) {
    if (short > .5) {
      const padding = parseFloat(getComputedStyle(list).getPropertyValue('padding-top')) || 0;
      keep(list, 'padding-top', padding + short);
    }
    const delta = short > .5 ? position() - top : moved;
    const wanted = window.scrollY + delta;
    const end = Math.max(0, document.documentElement.scrollHeight - innerHeight);
    const extra = wanted - end;
    if (extra > .5) {
      const padding = parseFloat(getComputedStyle(list).getPropertyValue('padding-bottom')) || 0;
      keep(list, 'padding-bottom', padding + extra, wanted);
      if (coverRoom) roomy.coverRange = { end, limit: document.documentElement.scrollHeight - innerHeight };
    }
    return position() - top;
  }
  const home = $('new-message-sheet'), resting = home.parentElement === list && !home.open && home.contains(hold);
  if (!(short > 0) || !resting && !list.contains(hold) && !(list.compareDocumentPosition(hold) & Node.DOCUMENT_POSITION_FOLLOWING)) return moved;
  const [room, side] = resting ? [home, '--hold-room'] : [list, list.contains(hold) ? 'padding-top' : 'padding-bottom'];
  const existing = previous && side === 'padding-top' ? parseFloat(getComputedStyle(list).getPropertyValue(side)) || 0 : 0;
  keep(room, side, existing + short);
  return position() - top;
}
function inView(node) { const box = node.getBoundingClientRect(); return box.bottom > 0 && box.top < innerHeight; }
// The first card in view. With More, or the New line that loads older
// messages, first in view at the top edge, what they load comes in where
// they were, and the Notebook below moves down, rather than holding still
// while the page jumps past all of it: the first card loaded after the last
// one drawn before goes where the control was. Since item 465 the New
// message composer rests between the last card and More, so the list's top
// no longer holds that place. When the repaint draws nothing after the last
// card, the list itself holds by its top. Loaded replies can gather messages
// above into their stacks; the page still stays where it was. A card in a
// reply stack is a card in view of its own, so a reply arriving above it in
// its stack moves it no more than one above the stack.
const MESSAGE_ENTRIES = '#messages > [data-id], #messages > .reply-stack > [data-id], #messages > .reply-stack > .stack-replies > [data-id]';
function firstInView() {
  return [...document.querySelectorAll(`${MESSAGE_ENTRIES}, #messages .dossier-cover, #messages [data-cover-revision], #messages [data-cover-run], #messages .stack-earlier:not(.stack-cover-history-control), #messages > [data-line=older]`)].find(inView);
}
// The first card drawn now, after last, that the list did not hold before:
// one loaded, not one a fold or a join only draws again.
function loadedAfter(list, before, last) {
  return entries(list).find(entry => !before.has(entry) && drawn(list, entry.dataset.id) && Boolean(last.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING));
}
// The New line, just below the oldest message the reader had not read when the
// topic opened, or further back as more became unread (TopicViews.line); faded
// where it is once nothing holds it (TopicViews.held).
function placeLine() {
  if (views.directMessages) return paintDirectMessages();
  const list = $('messages'), state = stackState(list);
  if (singleDossier?.enabled) {
    state.newLine?.remove();
    state.newLine = state.replyLineHeld = null;
    state.newLineSource = undefined;
    paintFoldedNames(list, views.messages);
    return;
  }
  if (!state.replyLineHeld || !views.held || state.newLineSource !== views.line?.id) {
    state.replyLineHeld = null;
    state.newLine = placeNewLine(list, lineSeq(list, views.line?.seq ?? null), document,
      (views.dossierPaging || views.olderCursor !== null) ? () => run(loadToUnread) : null, views.line?.sent_ms ?? null, views.held);
    state.newLineSource = views.line?.id;
  }
  paintFoldedNames($('messages'), views.messages);
}
function placeLineAfresh() {
  stackState($('messages')).replyLineHeld = null;
  views.placeAfresh();
}
function paintDirectMessages() {
  if (!views.directMessages || topicUnavailable || retired) return;
  views.directMessages.paint(views.messages, views.held ? views.line?.id : null, views.olderCursor !== null, views.windowGaps);
}

function createBubble(item) {
  const adoption = adoptPendingSend($('messages'), [...registry.sessions.values()].map(session => session.editor), item, {
    topicId: topic.id, authority: registry.runtime.current,
    current: () => !retired && !registry.disposed && !topicUnavailable && !authorityReviewPending(),
  });
  const card = adoption?.card ?? node('article');
  card.querySelector(':scope > .message-author')?.remove();
  card.querySelector(':scope > .message-reply-to')?.remove();
  card.className = 'message-card' + (item.author_id === bootstrap.actor ? ' own-message' : '');
  Object.assign(card.dataset, { id:item.id, seq:String(item.seq) });
  messageCards.paintBody(card, item, { adoption });
  paintCardDocuments(card, item);
  paintCardChoiceRows(card, item);
  observeReadEntry(card);
  return card;
}

const messageCards = {
  paintBody(card, item, { adoption, pinCurrent }) {
    const words = paintCardWords(card, item, cardWordOptions(item, { revision: revisionOf(item), copyFences: pinCurrent || views.directMessages ? true : 'feed',
      editableCode: !pinCurrent && !views.directMessages && mayEdit(item, editRights()), showChanges: messageChanges?.shown(item.id, revisionOf(item)) ?? true,
      displayRules: displayRules() }));
    // The same design can be visible in the feed, a dossier pin and a message pin.
    if (pinCurrent && item.design) words.id = 'pin-words-' + crypto.randomUUID();
    paintReleaseCard(card, item);
    // A locally submitted card can already have a picture strip to reconcile.
    if (adoption || item.attachments?.length) {
      if (adoption) adoptCardImages(card, item, cardImageBytes(item.id));
      paintCardImages(card, item, cardImageBytes(item.id));
      layoutCardPictures(card, item, keepListAnchor);
      bindCardImageMenus(card, item, pinCurrent);
    }
  },
  create(item) {
    const current = messageEntries.get(item.id);
    if (!current || Object.hasOwn(current.dataset, 'exchangePlaceholder')) {
      const adoption = registry && !stackFeed?.state.only && adoptPendingSend($('messages'), [...registry.sessions.values()].map(session => session.editor), item, {
        topicId: topic.id, authority: registry.runtime.current,
        current: () => !retired && !registry.disposed && !topicUnavailable && !authorityReviewPending(),
      });
      // The revision a click or keypress may clear is the one the card shows.
      // A reply can live in the card: its controls must not be inside a
      // native button. Return remains the message menu's; Space opens it.
      const card = adoption?.card ?? node('div'); card.tabIndex = 0; card.setAttribute('role', 'button');
      card.onclick = (_event, timing) => run(() => {
        if (!cardReplies?.shown(item.id)) return replyInCard(item.id, card, timing);
        timingCall(timing, 'retire', false);
        return openMessageReader(item.id, card);
      });
      card.addEventListener('keydown', event => {
        if (event.target !== card || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key === ' ') { event.preventDefault(); if (!event.repeat) card.click(); }
      });
      card.className = cardClass(item, bootstrap.actor, colorShown); card.dataset.id = item.id; card.dataset.seq = item.seq;
      // A byline acts separately from the message body.
      // Decide a source drag from its pointer travel, before the browser has
      // created any selection. A return to the starting point is still a drag.
      let sourcePress = null;
      card.addEventListener('pointerdown', event => {
        const words = event.target.closest?.('.message-preview');
        const designedWords = event.target.closest?.('[data-designed-words]');
        const inSource = words?.parentElement === card || designedWords?.closest?.('.message-card') === card;
        sourcePress = event.button === 0 && inSource ?
          { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false } : null;
      });
      const sourceTravel = event => {
        if (sourcePress?.id === event.pointerId && Math.hypot(event.clientX - sourcePress.x, event.clientY - sourcePress.y) > 4) sourcePress.dragged = true;
      };
      card.addEventListener('pointermove', sourceTravel);
      card.addEventListener('pointerup', sourceTravel);
      card.addEventListener('pointercancel', () => { if (sourcePress) sourcePress.dragged = true; });
      const open = card.onclick;
      card.onclick = (event, timing) => {
        if (event?.target?.closest?.('#reader, .card-reply-composer')) return;
        if (event?.target?.closest?.('.message-pop-out')) return;
        if (event?.detail > 0 && sourcePress?.dragged) return;
        // A stack's head row shows or hides its full message, or renames it (reply-stacks.mjs).
        if (headClick($('messages'), messageEntries.get(item.id), event)) return;
        // A message the reader folded is one row: a press on it unfolds it (stack-feed.mjs).
        if (foldedClick($('messages'), messageEntries.get(item.id), event)) return;
        const name = event?.target?.closest?.(item.writer_id ? '.delegated-for' : '.author-name');
        if (card.closest('[data-floating-entry]') && event?.target?.closest?.('.author-name, .delegated-for')) {
          event.stopPropagation();
          return;
        }
        if (name && item.author_kind === 'agent') return run(() => showMessageAuthorCard(item, name, card));
        if (name && item.writer_id && item.author_id !== bootstrap.actor) return run(() => pickColor(item.author_id, name, card, item.author_kind));
        // In a dossier a press on a message's header folds it; its words open it (item 471).
        if (headerClick($('messages'), messageEntries.get(item.id), event)) return;
        if (name && item.author_id !== bootstrap.actor) return run(() => pickColor(item.author_id, name, card, item.author_kind));
        if (mayEdit(feedMessages().get(item.id), editRights())) {
          const keyboard = event?.detail === 0 && event.target === card;
          const tappedWords = event?.detail > 0 && editPointer?.type === 'touch' && !editPointer.dragged &&
            plainPointerClick(event) && cardEditWords(event.target);
          if (keyboard || tappedWords) {
            const point = tappedWords && event.target.closest('.inline-code-editable')
              ? messageEditPoint(tappedWords, event.clientX, event.clientY) : null;
            return run(() => editMessageInCard(item.id, point));
          }
          return;
        }
        const opened = open(event, timing);
        rememberEditBodyClick(item.id, card, event, opened);
        return opened;
      };
      // On its card first, so a whisper's words name the card for a screen reader.
      const author = card.querySelector(':scope > .message-author') ?? node('span', undefined, 'message-author');
      if (author.parentElement !== card) card.prepend(author);
      paintCardAuthor(author, item);
      this.paintBody(card, item, { adoption });
      // A message between others is one quiet line that opens its card.
      const entry = betweenOthers(item, bootstrap.actor, bootstrap.actor_kind) ? foldCard(card, item, document, displayActor) : card;
      paintFold(entry, marks?.state(item.id)?.marked === true);
      return entry;
    }
    return current;
  },
  setShown(entry, item, show, messages) {
    if (entry.dataset.windowReference) return entry;
    const hasCard = !Object.hasOwn(entry.dataset, 'exchangePlaceholder');
    if (show === hasCard) return entry;
    const next = show ? this.create(item) : exchangePlaceholder(item);
    if (!show) {
      cardScroll?.forget(item.id, cardIn(entry));
      dropCardDocuments(entry); dropCardImages(entry); forgetReadEntry(entry);
    }
    entry.replaceWith(next);
    messageEntries.set(item.id, next);
    if (headerArrivalEntries.has(entry)) headerArrivalEntries.add(next);
    if (show) {
      paintMessageEntry(next, item, messages);
      observeReadEntry(next);
      paintCardReading(item.id, messages);
    }
    return next;
  },
};

function exchangePlaceholder(item) {
  const entry = node('span', undefined, 'exchange-placeholder');
  Object.assign(entry.dataset, { id: item.id, seq: String(item.seq), exchangePlaceholder: '' });
  entry.hidden = true;
  return entry;
}

// A pin owns its own copy. It need not be in the feed's loaded message window.
function paintPinnedCard(card, item, current) {
  const release = () => {
    dropCardDocuments(card);
    clearDesignedCard(card);
    dropCardImages(card);
  };
  try {
    paintCardColor(card, item, bootstrap.actor, colorShown);
    paintPinnedAuthor(card.querySelector(':scope > .message-author'), item);
    messageCards.paintBody(card, item, { pinCurrent: current });
    paintMessageEntry(card, item, feedMessages(), current);
    const quiet = agentTalk(item, bootstrap.actor, bootstrap.actor_kind, whisperPeople().kindOf);
    paintReading(card, item, { read: cardRead(item), quiet, go: goToMessage });
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

function paintFeedDesign(card, item, pinCurrent) {
  if (bootstrap.actor_kind !== 'human' || (!item.design && !card.hasAttribute('data-designed'))) return;
  const preview = item.preview && card.dataset.whole === 'shown'
    ? card.querySelector(':scope > .message-preview') : null;
  const whole = preview && drawnText(preview);
  const presented = typeof whole === 'string'
    ? { ...item, body: whole, revision: drawnRevision(preview), preview: false } : item;
  const name = item.acts?.name?.text;
  const drawn = paintDesignedCard(card, presented, {
    editableCode: !pinCurrent && mayEdit(item, editRights()),
    title: name || dossierPreview(presented) || 'Dossier',
    titleFromWords: !name,
    author: displayActor(item.author_id),
    mentionPeople: designMentionPeople(item.topic_id),
    loadImage: cardImageBytes(item.id),
    holdLayout: keepListAnchor,
    loadPlain: () => run(() => {
      if (pinCurrent) return pinCurrent() && openSource({ kind: 'message', id: item.id }, card, null, 'reply', null, { still: pinCurrent });
      const latest = feedMessages().get(item.id);
      if (latest && card.dataset.whole !== 'shown') {
        return cardScroll.showFull(card, latest, () =>
          !retired && !topicUnavailable && feedMessages().get(item.id) === latest && !latest.removal);
      }
    }),
  });
  if (drawn) bindCardImageMenus(card, item, pinCurrent);
}

const confirmedReaderDesignItems = new WeakMap();

function readableDesignRoot(source) {
  return bootstrap.actor_kind === 'human' && source?.source_ref?.kind === 'message' &&
    source.dossier?.root_id === source.source_ref.id && !source.withheld &&
    !source.removal && !source.withdrawal && !source.whisper && !source.reply_to;
}

function matchingDesignItem(source, item) {
  const id = source.source_ref.id;
  return item?.id === id && item.topic_id === source.topic_id &&
    item.stack_position?.root_id === id && !item.stack_position.trashed &&
    revisionOf(item) === revisionOf(source) &&
    !item.withheld && !item.removal && !item.withdrawal && !item.whisper;
}

function paintReaderDesign(host, source) {
  if (!readableDesignRoot(source)) return clearDesignedCard(host);
  const id = source.source_ref.id;
  const displayed = feedMessages().get(id);
  const loaded = confirmedReaderDesignItems.get(source)?.item;
  const item = matchingDesignItem(source, displayed) ? displayed :
    matchingDesignItem(source, loaded) ? loaded : null;
  const design = Object.hasOwn(source, 'design') ? source.design : item?.design;
  if (!design) return clearDesignedCard(host);
  const name = item ? item.stack_position.name?.text : source.dossier?.name?.text;
  return paintDesignedCard(host, { ...source, id, design }, {
    reader: true,
    editableCode: editableReaderSource(source),
    title: name || dossierPreview(source) || 'Dossier',
    titleFromWords: !name,
    author: displayActor(source.author) ?? '',
    mentionPeople: designMentionPeople(source.topic_id),
    loadImage: cardImageBytes(id),
    holdLayout: paint => {
      const parts = host.querySelectorAll(':scope > :not(.designed-card), .designed-card :is(h3, [data-designed-words], .card-image, figcaption)');
      const place = reader.captureVisiblePlace(parts);
      paint();
      reader.restoreVisiblePlace(place);
    },
  });
}

async function readReaderDesign(host, source, presentation) {
  if (!readableDesignRoot(source) || Object.hasOwn(source, 'design')) return;
  const id = source.source_ref.id, revision = revisionOf(source);
  if (matchingDesignItem(source, feedMessages().get(id))) return;
  const previous = confirmedReaderDesignItems.get(source);
  if (previous?.revision === revision && previous.presentation === presentation) return;
  // Paint the ordinary authorized source first. This bounded read supplies only
  // the optional design for the same opening in the still-current Reader.
  const current = () => !retired && !shell.peopleFenced && !authorityReviewPending() &&
    reader.dialog.open && !reader.card && !reader.editing && !reader.pendingSource &&
    reader.source === source && revisionOf(source) === revision && reader.presentation === presentation && registry.isCurrent(presentation) &&
    !presentation.sourceUnavailable && !presentation.availabilityUnconfirmed;
  if (!current()) return;
  const request = { revision, presentation, item: null };
  confirmedReaderDesignItems.set(source, request);
  try {
    const answer = checkedView(await api.view('topic_messages',
      { topic_id: source.topic_id, message_ids: [id] }, { readClass: 'background', whileBusy: current }), bootstrap.instance_id);
    const item = answer.items?.[0];
    if (!current() || answer.items?.length !== 1 || !matchingDesignItem(source, item)) return;
    request.item = item;
    request.paint = () => {
      if (!current()) {
        request.paint = null;
        return;
      }
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed &&
          (host.contains(selection.anchorNode) || host.contains(selection.focusNode))) return;
      request.paint = null;
      paintReaderDesign(host, source);
    };
    request.paint();
  } catch {
    // The authorized plain message stays available if the optional read is refused.
  }
}

const dataSubjectStrips = new WeakMap();
function wikiDoneChip(receipt) {
  const { name, pages, facts, proposed, topic_id, wiki_id } = receipt;
  const counts = [pages === 1 ? '1 page' : `${pages} pages`, facts === 1 ? '1 fact' : `${facts} facts`];
  const questions = receipt.question_counts;
  if (questions?.total) counts.push(`${questions.answered} of ${questions.total} answered`);
  if (proposed > 0) counts.push(`${proposed} waiting in Proposed`);
  const label = ['Wiki', name, ...counts].join(' · ');
  const button = node('button', label + ' ↗', 'message-data-subject wiki-done');
  button.type = 'button';
  button.title = label + ' · counted when sent';
  button.setAttribute('aria-label', button.title);
  button.onclick = event => {
    event.stopPropagation();
    run(() => openDestination(topicWikiTarget(topic_id, wiki_id), name, button));
  };
  return button;
}

function paintDataSubjectLinks(card, item, { inReader = false } = {}) {
  const visible = item && !item.withheld && !item.removal && !item.withdrawal;
  const receipt = visible && item.wiki_done;
  const subjects = visible && !inReader && Array.isArray(item.subjects)
    ? item.subjects.filter(subject => subject.kind === 'fact' || subject.kind === 'file') : [];
  let strip = dataSubjectStrips.get(card);
  if (!subjects.length && !receipt) {
    if (strip) { strip.remove(); dataSubjectStrips.delete(card); }
    return;
  }
  const key = JSON.stringify([subjects, receipt]);
  if (strip?.dataset.subjects === key) return;
  if (!strip) {
    strip = node('div', undefined, 'message-data-subjects');
    (inReader ? card : card.querySelector(':scope > .message-preview'))?.before(strip);
    dataSubjectStrips.set(card, strip);
  }
  strip.dataset.subjects = key;
  strip.replaceChildren(...subjects.map(subject => {
    const label = subject.field ?? subject.title;
    const button = node('button', ['About', subject.page, label].filter(Boolean).join(' · ') + ' ↗', 'message-data-subject');
    button.type = 'button';
    button.onclick = event => {
      event.stopPropagation();
      run(() => openWikiDiscussion({ ...subject, label, topicId: topic.id }, button));
    };
    return button;
  }));
  if (receipt) strip.append(wikiDoneChip(receipt));
}

async function openWikiDiscussion(subject, opener) {
  const arriving = beginWikiChoice();
  const current = () => arriving() && topic?.id === subject.topicId;
  const here = () => current() && opener.isConnected;
  const { destination, label } = checkedView(await api.view('knowledge_subject_destination', {
    topic_id: subject.topicId, kind: subject.kind, ref: subject.ref,
  }, { readClass: 'foreground', whileBusy: here }), bootstrap.instance_id);
  if (!here()) return;
  if (!destination && subject.kind !== 'file') return stayedWhy('This discussion has no accessible Wiki page.');
  await showTopicKnowledge();
  if (!current()) return;
  if (!topicKnowledge && !topicKnowledgeOpening) await showTopicKnowledge();
  if (!current() || !topicKnowledge) return;
  subject = { ...subject, label: subject.messageId ? label || subject.label : subject.label };
  if (!destination) {
    if (await topicKnowledge.openFileDiscussion(subject, current)) return true;
  } else {
    const frame = await topicKnowledge.openWiki(destination.wiki, null, false, current, false);
    if (current() && await frame?.visitDiscussion(destination, subject, current)) return true;
  }
  if (current()) stayedWhy('This discussion is no longer available.');
}

async function openWikiAction(route, explicit = false) {
  const arriving = beginWikiChoice();
  const current = () => arriving() && topic?.id === route.id;
  if (!current()) return;
  if (route.act === 'wiki-deadline-fact' || route.act === 'wiki-fact') {
    await showTopicKnowledge();
    if (!current()) return;
    if (!topicKnowledge && !topicKnowledgeOpening) await showTopicKnowledge();
    const knowledge = topicKnowledge;
    if (!current() || !knowledge?.closeWiki(false) || !await knowledge.closeFileDiscussion()) return;
    if (current() && knowledge.active()) {
      await knowledge.showCard(route.choice, $('main'), false, null, { requireCurrent: route.act === 'wiki-deadline-fact' });
    }
    return;
  }
  const [wikiId, pageId] = route.choice.split(':');
  return openWikiAddress(topicWikiTarget(route.id, wikiId, pageId), current, null, explicit);
}

const retiringWikiWriters = new Map();
function keepRetiringWikiWriter(writer) {
  const retiredWriting = retiringWikiWriters.get(writer);
  if (!retiredWriting) return Promise.resolve(true);
  if (retiredWriting.attempt) return retiredWriting.attempt;
  const { uploads } = retiredWriting;
  const unsaved = () => uploads?.current().filter(image => image.bytes_state === 'memory-only') ?? [];
  const showRecovery = error => {
    const group = retiredWriting.notice ??= node('div', undefined, 'notice');
    const line = group.firstElementChild ?? node('div');
    line.setAttribute('role', 'status');
    if (!line.parentElement) group.append(line);
    if (!group.isConnected) $('page-notices').append(group);
    const retry = () => keepRetiringWikiWriter(writer);
    const remove = unsaved().map(image => button('Remove unsaved ' + image.file.name, async () => {
      if (retiredWriting.attempt || !retiringWikiWriters.has(writer)) return;
      try { await uploads.remove(image.selection_id); }
      catch (error) { showRecovery(error); return; }
      await retry();
    }));
    showLine(line, [error, button('Save Wiki reply again', retry), ...remove]);
  };
  retiredWriting.attempt = (async () => {
    if (uploads) await Promise.allSettled([...uploads.adding.values(), ...uploads.running.values()]);
    for (const image of unsaved()) {
      if (!await uploads.capture(image)) throw Error('An image in the Wiki reply could not be saved on this device.');
    }
    await writer.keepLocal(writer.inline);
    retiringWikiWriters.delete(writer);
    writer.dispose();
    retiredWriting.notice?.remove();
    return true;
  })().catch(error => {
    retiredWriting.attempt = null;
    showRecovery(error);
    return false;
  });
  return retiredWriting.attempt;
}

const wikiReplyComposers = new Set();
function wikiDiscussionControls(current) {
  return {
    message: item => {
      const card = node('article', undefined, cardClass(item, bootstrap.actor, colorShown));
      const author = node('span', undefined, 'message-author');
      card.append(author);
      paintCardAuthor(author, item);
      paintCardWords(card, item, cardWordOptions(item, { revision: revisionOf(item), copyFences: true, displayRules: displayRules() }));
      const cue = card.querySelector('.message-preview-cue');
      if (cue) {
        const link = node('a', cue.textContent, cue.className);
        link.href = messageLink(item.topic_id, item.id);
        cue.replaceWith(link);
      }
      return card;
    },
    watchTopic: (topicId, signal, still, refresh) => {
      if (topicId === topic.id || !freshness?.enabled) return;
      const binding = () => ({ ...bootstrap, authority: registry.runtime.current });
      const opened = binding();
      const read = operation => registry.cleanup.read(options => {
        if (signal.aborted) throw new DOMException('The discussion closed.', 'AbortError');
        return operation(options);
      });
      const scope = { kind: 'topic', id: topicId };
      let watcher, starting, requested;
      const visible = () => document.visibilityState === 'visible';
      const start = () => {
        if (watcher || !still() || !visible()) return;
        if (starting) { requested = true; return; }
        starting = api.view('changes', { scope, limit: 50 }, { readClass: 'background', signal, whileBusy: still }).then(answer => {
          if (!still()) return;
          watcher = new Freshness({
            api, bootstrap: opened, topicId, checkpoint: changesPage(answer, opened, topicId).checkpoint, live, read, binding,
            keys: item => item.resource_kind === 'topic' ? [{ key: 'discussion', version: item.seq }] : [],
            refresh, denied: refresh, rebuild: refresh,
          });
          // Keep the initial refresh owed if the tab was hidden during the baseline read.
          watcher.invalidate('discussion', 0, true);
          void watcher.setVisible(visible());
        }).catch(error => {
          if (still() && readFailure(error).kind === 'forbidden') void refresh();
        }).finally(() => {
          starting = null;
          if (requested) {
            requested = false;
            start();
          }
        });
      };
      const stop = live?.listen(event => {
        if (refreshesContent(event) || event.state === 'live' && !watcher) {
          if (watcher) void watcher.request();
          else start();
        } else if (event.state === 'down' || event.state === 'unavailable') watcher?.schedule();
      });
      document.addEventListener('visibilitychange', () => {
        if (watcher) void watcher.setVisible(visible());
        else start();
      }, { signal });
      window.addEventListener('online', () => {
        if (watcher) void watcher.request();
        else start();
      }, { signal });
      signal.addEventListener('abort', () => { stop?.(); watcher?.dispose(); }, { once: true });
      start();
    },
    changed: () => freshness?.request(),
    seen: (topicId, item) => readThrough?.seenMessage(topicId, { id: item.id, seq: item.seq, revision: revisionOf(item) }),
    refreshCounts: () => {
      if (!current() || !freshness) return;
      freshness.invalidate('wiki_discussions', 0, true);
      void freshness.request({ changes: false });
    },
    retire: writer => {
      const editor = writer.inline?.editors.reply;
      const uploads = editor && writer.sessionFor(editor).uploads;
      if (uploads) uploads.retired = true;
      retiringWikiWriters.set(writer, { uploads, attempt: null, notice: null });
      void keepRetiringWikiWriter(writer);
    },
    writingChanged: editor => invalidateComparison(editor),
    writing: async (opened = null, still = current) => {
      if (!current() || !registry?.journal || !cardReplies || api.signedOut || authorityReviewPending()) return null;
      if (opened) {
        const parked = [...retiringWikiWriters.keys()].filter(writer => writer.inline?.topic.id === opened.topic.id);
        if ((await Promise.all(parked.map(keepRetiringWikiWriter))).some(saved => !saved))
          throw Error('Keep this page open until the earlier Wiki reply can be saved.');
      }
      const reads = (name, args, { readClass = 'foreground' } = {}) => api.view(name, args, { readClass, whileBusy: still });
      const roster = opened && opened.topic.id !== topic.id ? await scopedReplyRecipients(opened, reads, still) : {
        followRecipients: ui => {
          wikiReplyComposers.add(ui);
          return () => wikiReplyComposers.delete(ui);
        },
      };
      if (!still()) return null;
      return { api, bootstrap, journal: registry.journal, template: cardReplies.template,
        review: (...args) => run(() => showVersions(...args)), callbacks: {
        actorLabel, reach: recipientReach, addressable: addressPeople, seatEnded: actorSeatEnded, outsidePerson, outsideAudience: topicOutsideAudience, people: whisperPeople, dossierWakeScope,
        ...roster, reviewState,
        images: async editor => checkedView(await api.view('topic_images', {
          topic_id: editor.context.topicId,
        }, { readClass: 'foreground' }), bootstrap.instance_id),
        imageBytes: async item => (await api.media(bootstrap.instance_id, item.attachment, item.source_ref)).blob,
      } };
    },
  };
}

function paintMessageEntry(entry, item, messages, pinCurrent) {
  const card = cardIn(entry);
  paintCardDocuments(card, item, pinCurrent);
  paintReplyContext(card, item, messages);
  paintCardChoiceRows(card, item);
  paintAnswerLinks(card, item);
  paintDataSubjectLinks(card, item);
  if (item.design || card.dataset.designed) paintFeedDesign(card, item, pinCurrent);
}


function paintViews(kind, reactionId = null) {
  if (kind !== 'topic' && stackFeed?.singleDossierWorkflow?.defer(
    'paint:' + kind + ':' + reactionId, () => paintViews(kind, reactionId))) return;
  if (kind === 'reactions' && reactionId !== null) { paintThumbMessage(reactionId, false); return; }
  if (kind === 'message_design') {
    const id = reactionId;
    if (pressHold.down) { pressHold.after('design:' + id, () => paintViews(kind, id)); return; }
    const item = feedMessages().get(id), entry = messageEntries.get(id);
    const card = entry && cardIn(entry);
    if (item && card) keepListAnchor(() => {
      layoutCardPictures(card, item, keepListAnchor);
      paintFeedDesign(card, item);
    });
    return;
  }
  if (questionStates) for (const item of feedMessages().values()) questionStates.of(item);
  // Notebook pages remain admitted in TopicViews for reads and links. Their
  // visible list belongs to the right rail, so a memory update moves no feed.
  if (kind === 'memory') return;
  if (kind === 'offer') { reader?.paintOffer(); return; }
  if (kind === 'dossierCounts') { refreshDossierCounts(); return; }
  // All but the header and the people, which repaint in place, move the list:
  // under a press held down they wait for it to end, so the click lands where it began.
  if (kind === 'answered_in' && pressHold.down) {
    pressHold.after('answered_in:' + reactionId, () => paintViews(kind, reactionId));
    return;
  }
  if (kind !== 'topic' && pressHold.down) { pressHold.after(kind, () => paintViews(kind)); return; }
  if (views.directMessages && kind === 'messages') {
    arrivalsForFeed = null;
    releaseWindowReferences();
    paintDirectMessages();
    menu?.paint();
    syncCardReplies();
    paintSubmittedWriting();
    noteRead();
    return;
  }
  if (kind === 'answered_in') {
    const item = feedMessages().get(reactionId), entry = messageEntries.get(reactionId);
    if (item && entry) {
      const card = cardIn(entry);
      paintAnswerLinks(card, item);
      if (!views.directMessages && item.added_edit_asks?.length) {
        paintAwaiting(card, item);
        keepListAnchor(() => feedOf().updateReading([reactionId]), null, { openingActs: true });
      }
    }
    if (item && reader?.source?.source_ref?.id === reactionId) {
      reader.source.answered_in = item.answered_in;
      reader.paintOrigin(reader.source);
    }
    return;
  }
  if (kind === 'acts' || kind === 'edited') stackFeed?.shelf?.refresh();
  const dossierPaging = views?.dossierPaging;
  if (dossierPaging && (kind === 'acts' || kind === 'messages' && dossierPaging.newest < views.newest)) {
    dossierPaging.newest = views.newest;
    refreshDossierCounts();
  }
  if (kind === 'messages' && stackFeed && stackFeed.archiveNewest !== views.newest) {
    if (stackFeed.archiveNewest !== undefined) {
      stackFeed.shelf?.refresh();
      const trash = stackFeed.shelf?.trash;
      if (trash) run(() => trash.refreshUnread());
    }
    stackFeed.archiveNewest = views.newest;
  }
  if (kind === 'starred') { keepListAnchor(paintStarredStatus); return; }
  if (kind === 'window') { keepListAnchor(paintWindowGaps); return; }
  // A thumbs-up reads its message (card-reading.mjs, readNow): its card, and its stack's count of new replies, read so.
  if (kind === 'reactions') { keepListAnchor(() => { paintCardReading(); stackMessages(); menu?.paint(); }); paintReaderThumb$(); forYouWindow?.syncPoppedOut(); return; }
  // A star, a stack's name, a join or a place, here or on another device (stack-feed.mjs).
  // An act changes marks/positions, not the admitted original's body. Keep
  // its entry for the acted-card anchor; sync retires only changed membership.
  if (kind === 'acts') {
    const coverIds = reactionId;
    keepListAnchor(() => {
      let affected = coverIds;
      const redraw = () => { affected = null; stackMessages(); };
      if (coverIds && !views.directMessages) feedOf().updateReading(coverIds, redraw);
      else redraw();
      paintMessageUpdates(affected);
      if (affected) paintReaderTitle();
      menu?.paint(affected?.map(id => messageWindows?.entryOf(id) ?? messageEntries.get(id)).filter(Boolean));
    }, null, { coverChange: true, openingActs: coverIds ?? true });
    forYouWindow?.syncPoppedOut();
    return;
  }
  // A message edited, here or elsewhere: its card and the lines that read its words (docs/message-edit.md).
  if (kind === 'edited') {
    const revised = views.takeRevised(), edits = views.takeEdits();
    keepListAnchor(() => repaintEdited(revised, edits), null, { revised, incoming: true });
    if (views.directMessages) paintDirectMessages();
    noteRead(); return;
  }
  // The person's own note or saved reply on a message, saved, emptied or sent here or elsewhere: its card's marks (item 127).
  if (kind === 'yours') { keepListAnchor(() => repaintYours(views.takeYours())); return; }
  // The line moves under the reader's eyes: the card they are looking at stays where it is.
  if (kind === 'line') { keepListAnchor(placeLine); return; }
  if (kind === 'topic') {
    if (authorityReviewPending()) return;
    keepListAnchor(() => {
      const restoringAccess = topicUnavailable;
      topicUnavailable = false;
      desktopTopicBar?.setAvailable(true);
      topic = views.topic;
      topicKnowledge?.paste?.refresh();
      paintCurrentTarget();
      // Restore the reader's pick before the rail reads again.
      if (bootstrap.actor_kind === 'human') {
        railTag = savedRailTag();
        openDossiers?.setTag(railTag);
        stackFeed?.shelf?.tagChanged(railTag);
        if (restoringAccess) shell.tagChanged();
      }
      if (questionStates && questionStates.archived !== Boolean(topic.archived)) {
        questionStates.archived = Boolean(topic.archived);
        freshness?.invalidate('acts', 0, true);
      }
      if (topicSharedLinks?.topicVersion !== topic.version || restoringAccess) {
        if (topicSharedLinks) topicSharedLinks.topicVersion = topic.version;
        topicSharedLinks?.refresh();
      }
      shell.topicChanged();
      // The panel paints the header with the newest topic it has seen.
      if (topicState) topicState.paint(topic, views.participants); else paintHeader(topic);
      if (registry.inline) {
        registry.inline.topic = structuredClone(topic);
        inline.$('destination').textContent = `To ${topicDisplayTitle(topic)}${personPage ? ' · private' : ''}`;
      }
      // shell.topicChanged() already updated the outline, including folders.
      if (!shell.outline) topicRail?.updateCurrent(topicWithWaitCounts(topic));
      paintParticipants(topic, views.participants);
      topicAgents?.page?.topicRoster?.paintFirst();
      drawFeed(true);
      if (registry?.current?.topicUpdatesPaused) { registry.current.topicUpdatesPaused = false; reader.paintStatus(); }
      paintMarks();
    }, null, { incoming: true });
    noteRead(); return;
  }
  const holdHeader = kind === 'messages' && holdFeedArrivals($('messages'), arrivalsForFeed);
  const paint = () => keepListAnchor(() => {
  if (kind === 'messages') {
    topicAgents?.page?.topicRoster?.paintFirst();
  }
  const reading = kind === 'messages' ? readingLatest($('messages'), id => messageEntries.get(id)) : null;
  if (kind === 'messages' && views.windowOptions) { releaseWindowReferences(); syncDossierHeads(); }
  // Newest first, so where each new card goes is at or after where the one before it went.
  const renderedMessages = kind === 'messages' ? feedMessages() : null;
  const arriving = renderedMessages && arrivalsForFeed;
  const delayedReplies = new Set();
  const arrivals = arriving && new Set();
  if (renderedMessages) for (const id of new Set([...(arriving ?? []), ...coldReplyIds])) {
    const item = renderedMessages.get(id);
    if (!item) { coldReplyIds.delete(id); continue; }
    const root = item.stack_position?.root_id;
    // A live reply needs its actual dossier head for its first paint. The
    // named head read uses the full TopicViews map, including held replies.
    if (dossierHeads && item.reply_to && root && root !== id && !renderedMessages.has(root) && !messageEntries.has(id)) {
      delayedReplies.add(id);
      renderedMessages.delete(id);
    } else {
      coldReplyIds.delete(id);
      if (arriving?.has(id)) arrivals.add(id);
    }
  }
  if (kind === 'messages') for (const [id, entry] of messageEntries) if (!renderedMessages.has(id)) {
    dropCardDocuments(entry); dropCardImages(entry); forgetReadEntry(entry); entry.remove(); messageEntries.delete(id);
  }
  const list = $('messages');
  // The first dossier page can build its new stacks offscreen. A feed with
  // existing cards or local sends still uses the ordinary connected repaint.
  const firstEntries = kind === 'messages' && dossierPaging && stackFeed?.newestSeen == null &&
    !messageEntries.size && !hasPendingSendCards(list) ? [] : null;
  let following = list.firstElementChild;
  const messages = renderedMessages;
  for (const item of messages ? [...messages.values()].sort((a, b) => b.seq - a.seq) : []) {
    let card = messageEntries.get(item.id);
    if (!card) {
      const defer = (item.dossier_layout_extra || item.dossier_exchange?.labelled && item.author_id !== bootstrap.actor) &&
        !item.yours?.note && !item.yours?.reply && !item.removal;
      const entry = defer ? exchangePlaceholder(item) : messageCards.create(item);
      if (firstEntries && !entry.isConnected) firstEntries.push(entry);
      else {
        if (singleDossier?.enabled && item.stack_position?.root_id !== singleDossier.root) entry.hidden = true;
        // Insert before the composer, retaining the message's ordinary sequence.
        while (following && following !== $('new-message-sheet') && !(Number(following.dataset.seq) < item.seq)) following = following.nextElementSibling;
        list.insertBefore(entry, following);
      }
      messageEntries.set(item.id, entry);
      observeReadEntry(entry);
      card = entry;
      if (holdHeader && arriving?.has(item.id) && item.author_id !== bootstrap.actor) headerArrivalEntries.add(entry);
    }
    if (!Object.hasOwn(card.dataset, 'exchangePlaceholder')) paintMessageEntry(card, item, messages);
    // A whispered answer arrived: the whisper it answers no longer waits for one.
    const asked = item.whisper && item.reply_to ? views.messages.get(item.reply_to) : null;
    if (asked?.no_answer && item.author_id === asked.private_to) {
      asked.no_answer = false;
      const entry = messageEntries.get(asked.id);
      if (entry) paintCardAuthor(cardIn(entry).querySelector('.message-author'), asked);
    }
    learnReply(views.messages, item, bootstrap.actor);
    if (views.dossierPaging && bootstrap.actor_kind === 'human') views.learnDossierReply(item);
  }
  if (kind === 'messages') {
    syncDossierHeads();
    messageWindows?.sync(arrivals);
    // A direct answer settles the Ask before the folded summary is drawn.
    paintCardReading();
    const delayedArrivals = [...delayedReplies].filter(id => arriving?.has(id));
    arrivalsForFeed = delayedArrivals.length ? new Set(delayedArrivals) : null;
    const items = [...views.messages.values()];
    feedOf().arrived(delayedReplies.size ? items.filter(item => !delayedReplies.has(item.id)) : items,
      reading, firstEntries, arrivals);
    if (recordArrival) deferRecordFolds(recordArrival);
  }
  if (kind === 'messages') {
    movedDossiers.paint($('messages'), views.movedPointers ?? []);
    placeLine(); menu?.paint(); paintDossierSourceStatus();
  }
  if (kind === 'messages') {
    paintMessageContext(); syncCardReplies(); paintSubmittedWriting();
  }
  }, null, { incoming: kind === 'messages', coverChange: kind === 'messages', holdHeader });
  const recordArrival = kind === 'messages' && arrivalsForFeed?.size && views.dossierPaging &&
    document.scrollingElement && !$('messages').hidden
    ? beforeRecordArrival(arrivalsForFeed, holdHeader ? null : feedInteraction($('messages')), holdHeader) : null;
  paint();
  if (holdHeader) offerHeldRepliesAbove($('messages'));
  if (recordArrival) afterRecordArrival(recordArrival);
  if (kind === 'messages') noteRead();
}
// Each admitted canonical message's entry; local submitted writing is separate.
const messageEntries = new Map();
const windowEvictions = new Set(), windowTargets = new Set();
let windowGapHost = null, windowReadSerial = 0, coldArrivals = null;
function topicWindowOptions() {
  const pins = new Set(windowTargets), visible = [], external = new Set();
  if (singleDossier?.enabled && singleDossier.root) pins.add(singleDossier.root);
  for (const id of stackFeed?.noticePage?.roots.keys() ?? []) pins.add(id);
  if (messageWindows) for (const id of messageWindows.pins()) pins.add(id);
  const active = document.activeElement;
  const selection = document.getSelection?.();
  const ranges = selection && !selection.isCollapsed ? Array.from({ length: selection.rangeCount }, (_, n) => selection.getRangeAt(n)) : [];
  for (const [id, entry] of messageEntries) {
    if (pressHold.down) pins.add(id);
    if (!messageWindows?.isMoved(id) && (halfShown.has(Number(entry.dataset.seq)) || atMiddle.has(Number(entry.dataset.seq)))) {
      pins.add(id); visible.push(id);
    }
    if (entry.contains(active)) pins.add(id);
    if (ranges.some(range => range.intersectsNode(entry))) pins.add(id);
  }
  // Covers are siblings of canonical message entries. Protect the current
  // displayed head, letting the existing planner reserve its dossier root.
  // Recompute each time: reading a cover never pins all historical members.
  for (const section of $('messages').querySelectorAll(':scope > .reply-stack')) {
    const id = section.dataset.stack, cover = section.querySelector(':scope > .dossier-cover');
    if (!cover?.isConnected || !messageEntries.has(id) || !cover.getClientRects().length) continue;
    const box = cover.getBoundingClientRect();
    const shown = box.height > 0 && box.width > 0 && box.bottom > 0 && box.top < innerHeight;
    if (shown || cover.contains(active) || ranges.some(range => range.intersectsNode(cover))) pins.add(id);
    if (shown) visible.push(id);
  }
  for (const source of [reader?.source, registry?.current?.source]) {
    if (source?.source_ref?.kind === 'message') {
      pins.add(source.source_ref.id);
      if (!views.messages.has(source.source_ref.id)) external.add(source.source_ref.id);
    }
  }
  if (messageEdit?.id) { pins.add(messageEdit.id); if (!views.messages.has(messageEdit.id)) external.add(messageEdit.id); }
  if (menu?.lit?.isConnected) pins.add(menu.lit.dataset.id);
  if (listActAnchor?.id) pins.add(listActAnchor.id);
  const held = anchorHold?.anchor?.closest?.('[data-id]')?.dataset.id;
  if (held) pins.add(held);
  const written = writtenMessageId();
  if (written) pins.add(written);
  for (const session of registry?.sessions.values() ?? []) for (const submission of session.editor.submissions) {
    const pending = pendingSendCard(submission.id);
    if (!pending) continue;
    // A local reply can sit inside its parent's dossier. Retiring that
    // placement would disconnect its independent writing/image owner.
    const parent = pendingSendReplyTo(submission);
    if (parent) pins.add(parent);
    const sectionHead = pending.closest?.('.reply-stack')?.dataset.stack;
    if (sectionHead) pins.add(sectionHead);
    if (submission.status === 'confirmed') pins.add(submission.receipt.result.message_id);
  }
  return { pins, budget: Math.max(0, 300 - external.size), ...(views?.dossierPaging && { maxRuns: 300 }), anchor: held ?? listActAnchor?.id ?? visible[0] ?? null };
}
function queueWindowEvictions(ids) {
  for (const id of ids) windowEvictions.add(id);
  if (views?.dossierPaging && ids.length) {
    views.dossierPaging.hasEvicted = true;
    queueMicrotask(() => refreshDossierCounts(true));
  }
}
function releaseWindowReferences() {
  if (!windowEvictions.size) return;
  for (const id of windowEvictions) {
    const entry = messageEntries.get(id), seq = Number(entry?.dataset.seq ?? views.windowHints.get(id)?.seq);
    const pending = arrivalsForFeed?.delete(id);
    const cold = coldReplyIds.delete(id);
    if (!views.messages.has(id)) views.dossierPaging?.replies.delete(id);
    if ((newAbove.delete(id) || pending || cold) && Number.isSafeInteger(seq)) coldArrivals = {
      before: Math.max(coldArrivals?.before ?? 0, seq + 1), after: Math.min(coldArrivals?.after ?? seq - 1, seq - 1) };
    if (entry) {
      dropCardDocuments(entry); dropCardImages(entry); cardScroll?.forget(id, cardIn(entry));
      forgetReadEntry(entry); entry.remove(); messageEntries.delete(id);
    }
    halfShown.delete(seq); atMiddle.delete(seq); openedIds.delete(id);
    cardReplies?.retire(id); cardReplies?.closed.delete(id); cardReplies?.queue.delete(id);
    if (registry?.cards.get(id) !== registry?.current) registry?.cards.delete(id);
    messageChanges?.hidden.delete(id);
  }
  windowEvictions.clear();
  const retained = new Set([...views.messages.keys(), ...views.windowRoots]);
  // A previous size hold may contain retired cards, layouts and arrival
  // objects. The surrounding repaint captures/restores its current anchor.
  anchorHold = null;
  visitNew?.retain(retained);
  const facts = new Set(retained);
  for (const id of views.windowHints.keys()) facts.add(id);
  for (const id of [reader?.source?.source_ref?.id, registry?.current?.source?.source_ref?.id, messageEdit?.id]) if (id) facts.add(id);
  for (const map of [messageChanges?.hidden, questionStates?.closed, questionStates?.removed]) {
    if (map) for (const id of map.keys()) if (!facts.has(id)) map.delete(id);
  }
  forgetStackMessages($('messages'), retained); stackFeed?.forgetMessages(retained);
}
async function readWindowGap(gap, arrival = false, forward = false) {
  if (retired || topicUnavailable || registry.disposed || authorityReviewPending()) return false;
  const request = ++windowReadSerial, currentViews = views, currentTopic = topic, access = listAccessEpoch, generation = registry.generation;
  const windowReadStart = views.windowKnowledge;
  const current = () => request === windowReadSerial && views === currentViews && topic === currentTopic && access === listAccessEpoch &&
    generation === registry.generation && !retired && !topicUnavailable && !registry.disposed && !authorityReviewPending();
  const foreground = registry.cleanup.foreground();
  try {
    const page = checkedView(await foreground.read(options => api.view('topic_messages', {
      topic_id: currentTopic.id, audience: 'all', direction: forward ? 'after' : 'before',
      // Include the lower boundary in an ascending read so TopicViews can
      // join the existing run even when global sequence numbers have gaps.
      cursor: forward ? gap.after - 1 : gap.before, limit: 30 }, options)), bootstrap.instance_id);
    if (!current()) return false;
    if (views.directMessages) return views.messagesPage(page, { anchored:true, contiguous:!forward,
      cursor:forward ? Number.MAX_SAFE_INTEGER : gap.before, windowEpoch:views.windowEpoch, windowReadStart });
    const wanted = page.items.filter(item => item.seq > gap.after).at(-1);
    if (wanted) windowTargets.add(wanted.id);
    try {
      // This still-current foreground navigation admits into today's window;
      // passive arrivals alone do not cancel the person's read-back gesture.
      if (!views.messagesPage(page, { anchored: true, contiguous: true, cursor: gap.before, draw: !arrival,
        windowEpoch: views.windowEpoch, windowReadStart })) return false;
      if (coldArrivals === gap) coldArrivals = page.next_cursor !== null && page.next_cursor > gap.after
        ? { before: page.next_cursor, after: gap.after } : null;
      if (arrival) {
        // New messages can re-admit a reply evicted during its head read.
        // Hold their presentation until their dossier is present, without
        // producing the reading and placement effects of a new delivery.
        for (const item of page.items) if (item.seq > gap.after && item.reply_to) coldReplyIds.add(item.id);
        views.paintMessages();
      }
      if (wanted && current()) {
        if (arrival && coldReplyIds.has(wanted.id)) await landOnMessage(wanted.id, { exact: true });
        else {
          const card = landOn(wanted.id, { full: true }); card?.focus({ preventScroll: true });
        }
      }
      paintWindowGaps(); return true;
    } finally { if (wanted) windowTargets.delete(wanted.id); }
  } finally { foreground.release(); }
}
function paintWindowGaps() {
  if (singleDossier?.enabled) { if (windowGapHost) windowGapHost.hidden = true; return; }
  if (!views?.windowOptions || views.directMessages) return;
  windowGapHost ??= node('nav', undefined, 'topic-window-gaps');
  const feed = $('messages'), dossierPaging = views.dossierPaging;
  windowGapHost.setAttribute('aria-label', dossierPaging ? 'Topic dossier pages' : 'More topic messages');
  if (!dossierPaging && windowGapHost.parentElement !== feed.parentElement) feed.after(windowGapHost);
  const gaps = [...(coldArrivals ? [{ ...coldArrivals, arrival: true, original: coldArrivals }] : []),
    ...(dossierPaging ? [] : views.windowGaps)];
  const before = new Map([...windowGapHost.children].map(control => [control.dataset.windowGap, control]));
  const controls = gaps.map(gap => {
    const key = `${gap.arrival ? 'new' : 'gap'}:${gap.before}:${gap.after}`;
    const control = before.get(key) ?? node('button', gap.arrival ? 'New messages' : 'More messages');
    control.type = 'button'; control.dataset.windowGap = key;
    control.onclick = () => run(() => readWindowGap(gap.original ?? gap, gap.arrival));
    return control;
  });
  if (dossierPaging?.counts?.open) {
    const count = before.get('dossier-count') ?? node('span', undefined, 'topic-dossier-count');
    count.dataset.windowGap = 'dossier-count';
    const total = dossierPaging.counts.open;
    const state = stackState(feed);
    const shown = new Set(state.stacks.filter(stack => !state.below.has(stack.id) && !positionOf(stack)?.below &&
      (state.showCoordination || !state.coordination.has(stack.id) || state.sections.get(stack.id)?.dataset.coordinationRevealed === 'true'))
      .map(stack => stack.dossier)).size;
    // A confirmed return can draw the dossier before the counts read lands.
    if (shown <= total) {
      const words = `${shown} of ${total} shown`;
      if (count.textContent !== words) count.textContent = words;
      controls.unshift(count);
    }
  }
  if (dossierPaging?.cursor || dossierPaging?.gapReadFailed) {
    const older = before.get('dossiers') ?? node('button');
    const retry = dossierPaging.gapReadFailed;
    const label = retry ? 'Retry finding missing dossiers' : 'Show earlier dossiers';
    if (older.textContent !== label) older.textContent = label;
    older.type = 'button'; older.dataset.windowGap = 'dossiers';
    older.disabled = Boolean(retry ? dossierPaging.countFlight : dossierPaging.flight);
    older.onclick = retry ? () => run(refreshDossierCounts) : event => run(() => loadEarlierDossiers(event.detail === 0));
    controls.unshift(older);
  }
  if (views.windowPressure) {
    const status = before.get('pressure') ?? node('span', 'More messages are waiting while this view is held.');
    status.dataset.windowGap = 'pressure'; status.setAttribute('role', 'status'); controls.push(status);
  }
  const counts = dossierPaging?.counts;
  const kept = (counts?.open_dossiers ?? counts?.open ?? 0) - (counts?.open ?? 0);
  if (kept > 0) {
    const button = before.get('kept-dossiers') ?? node('button', undefined, 'open-dossiers-end');
    button.type = 'button';
    button.dataset.windowGap = 'kept-dossiers';
    const words = `${kept} closed · in Dossiers →`;
    if (button.textContent !== words) button.textContent = words;
    button.onclick = () => run(async () => {
      const roster = openDossiers, gesture = readingGesture;
      if (!roster || !canReadOpenDossiers()) return;
      if (roster.media.matches) {
        roster.open(roster.heading, button);
        return;
      }
      chooseRailTag(null);
      if (!panes.things?.shows()) panes.things?.open();
      await roster.focusFirstKept(() => roster === openDossiers && gesture === readingGesture);
    });
    controls.push(button);
  }
  if (controls.length !== windowGapHost.children.length || controls.some((control, n) => control !== windowGapHost.children[n])) windowGapHost.replaceChildren(...controls);
  const hideGaps = topicUnavailable || !controls.length;
  if (windowGapHost.hidden !== hideGaps) windowGapHost.hidden = hideGaps;
}
const movedDossiers = new MovedDossiers({ doc: document, actorName: displayActor,
  href: (topicId, rootId) => routeHref(rootId ? topicTarget(topicId, rootId) : { kind: 'topic', id: topicId }) });
// Documents use the Reader's actual Open/Download control (1117), but their
// URLs belong to the card. An unrelated Reader releases none of these files.
const cardDocumentStates = new Map();
const cardDocumentKey = item => JSON.stringify([item.id, revisionOf(item), item.attachments ?? []]);
function dropCardDocuments(root = null) {
  for (const [card, state] of cardDocumentStates) if (!root || root === card || root.contains(card)) {
    state.active = false;
    for (const release of state.downloads) release();
    state.strip.remove(); cardDocumentStates.delete(card);
  }
}
function paintCardDocuments(card, item, pinCurrent) {
  const images = new Set(cardImages(item));
  const files = (item.attachments ?? []).filter(file => file && !images.has(file));
  if (!files.length || item.removal || retired || topicUnavailable || registry?.disposed || authorityReviewPending()) { dropCardDocuments(card); return; }
  const key = cardDocumentKey(item), epoch = listAccessEpoch;
  const previous = cardDocumentStates.get(card);
  if (previous?.key === key && previous.epoch === epoch) return;
  dropCardDocuments(card);
  const strip = node('span', undefined, 'attachments card-documents');
  // Preserve the native button/link act without also replying or folding.
  strip.addEventListener('click', event => event.stopPropagation());
  strip.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); });
  const state = { key, epoch, strip, active: true, downloads: new Set() };
  cardDocumentStates.set(card, state);
  const current = () => {
    if (!state.active || cardDocumentStates.get(card) !== state || !card.isConnected || retired || topicUnavailable ||
        registry.disposed || authorityReviewPending() || listAccessEpoch !== epoch) return false;
    if (pinCurrent) return pinCurrent();
    const latest = feedMessages().get(item.id);
    return cardIn(messageEntries.get(item.id)) === card && latest && !latest.removal && cardDocumentKey(latest) === key;
  };
  for (const file of files) {
    const row = node('span', undefined, 'card-document');
    const notice = node('span', undefined, 'card-document-notice'); notice.setAttribute('role', 'status'); showLine(notice, '');
    row.append(sentAttachmentControl(file, { kind: 'message', id: item.id }, current,
      failure => showLine(notice, failure ? [`${file.name ?? 'attachment'}:`, failure] : ''),
      { topicId: item.topic_id, downloads: state.downloads }), notice);
    strip.append(row);
  }
  card.append(strip);
}
// A card's image, read through its message, so only a reader of the message gets it (item 474).
const cardImageBytes = id => async attachment => (await api.media(
  bootstrap.instance_id, attachment, { kind: 'message', id }, { messagePicture: true })).blob;
function bindCardImageMenus(card, item, pinCurrent) {
  for (const host of card.querySelectorAll('.card-image')) {
    const attachment = host.cardAttachment;
    const current = () => host.isConnected && !retired && !topicUnavailable && !registry?.disposed &&
      !authorityReviewPending() && (pinCurrent ? pinCurrent() :
        feedMessages().get(item.id)?.attachments?.some(file => file.id === attachment.id && file.sha256 === attachment.sha256));
    let notice = host.querySelector('.card-document-notice');
    bindAttachmentMenu(host, { ...attachmentActions({ attachment, source: { kind: 'message', id: item.id }, topicId: item.topic_id, api,
      instanceId: bootstrap.instance_id, current, inline: true, notice: words => {
        notice ??= node('span', undefined, 'card-document-notice');
        notice.setAttribute('role', 'status');
        host.after(notice);
        showLine(notice, words);
      } }), anchor: () => host.querySelector('img') });
  }
}
// Prefer the reader’s saved choice. Only agents have default colors.
const colorShown = (id, kind = 'agent') => id === bootstrap.actor || outsidePerson(id) ? null
  : colors?.color(id, kind) ?? defaultColor(id, kind);
let outsideParticipants = new Map(), outsideDirectory = new Map();
function outsidePerson(id, records = null) {
  return (records ? records.find(person => actorId(person) === id && person.outside === true)
    : outsideParticipants.get(id)) ?? outsideDirectory.get(id);
}
function topicOutsideAudience(id) {
  return id === topic?.id ? outsideAudience(views?.participants) : [];
}
// Only the label changes; all record lookup, color and routing keep the ID.
const historicalActors = new Map();
let paintedRetiredRevision = 0;
function displayActor(id) {
  if (!id) return id;
  const historical = historicalActors.get(id);
  if (historical?.retired) return retiredName(historical);
  const name = directoryNames.get(id) || views?.participants?.find(person => actorId(person) === id && person.name)?.name
    || outcomeMembers?.find(person => actorId(person) === id && person.name)?.name || historical?.name;
  // A background name read can finish after the first paint. Use readable
  // words for an identity whose name has yet to arrive.
  return actorName({ id, name: name || (opaquePersonId(id) ? 'Person' : 'Someone') });
}

async function refreshHistoricalActors(read, current) {
  const source = registry.current?.source;
  const identities = new Map();
  const sources = new Set();
  if (source?.source_ref?.kind === 'message') sources.add(source.source_ref.id);
  const messages = feedMessages();
  for (const item of messages.values()) {
    identities.set(item.author_id, item.id);
    if (item.reply_to_author) identities.set(item.reply_to_author, item.id);
  }
  for (const id of identities.values()) sources.add(id);
  const ids = [...sources], updates = new Map();
  for (let start = 0; start < ids.length; start += 32) {
    const answer = checkedView(await read('topic_author_history', { topic_id: topic.id, message_ids: ids.slice(start, start + 32) }), bootstrap.instance_id);
    if (!current() || answer.topic_id !== topic.id) return false;
    for (const item of answer.items) updates.set(item.actor_id, item.history);
  }
  for (const [id, history] of updates) rememberActorStatus(historicalActors, id, history);
  for (const [id, entry] of messageEntries) {
    const item = messages.get(id);
    if (!item) continue;
    const card = cardIn(entry);
    const author = card?.querySelector('.message-author');
    if (author && updates.has(item.author_id)) paintCardAuthor(author, item);
    paintFold(entry);
    if (card && updates.has(item.reply_to_author)) paintReplyContext(card, item);
  }
  if (source && registry.current?.source === source && updates.has(source.author)) {
    source.author_history = historicalActors.get(source.author);
    reader.paintOrigin(source);
  }
  return true;
}
// All person choices use the same directory cohort, even when a picker
// offers only the people in this topic or on one outcome team.
function personChoice(person, people) {
  const roster = [...directoryPeople, ...people.filter(member => !directoryNames.has(actorId(member)))];
  const known = roster.find(member => actorId(member) === actorId(person));
  return actorChoice(known ?? person, roster, colorShown);
}

// Where someone chooses a recipient, equal display names must remain distinguishable.
function actorLabel(id) {
  const known = new Map();
  for (const person of [...views?.participants ?? [], ...outcomeMembers ?? [], ...directoryPeople]) {
    const key = actorId(person);
    if (!known.has(key) || !known.get(key).name && person.name) known.set(key, person);
  }
  return personChoice(known.get(id) ?? { id }, [...known.values()]);
}
// Replies gather under the message they answer on every topic page, the
// conversation's included (reply-stacks.mjs). A folded stack keeps in view a
// reply the person has not read and, in the conversation, one whose card asks
// something of them: an item nothing has settled, or an ask waiting on them.
function refreshDossierHeads(id = null) {
  if (!dossierHeads) return;
  dossierHeads.invalidate(id);
  syncDossierHeads();
}
function syncDossierHeads() {
  if (!dossierHeads || topicUnavailable || registry?.disposed || authorityReviewPending()) return;
  // Position reads may split/join dossiers without a new message page.
  // Recompute their supplemental-original reservations before admitting DOM.
  views.trimWindow?.();
  dossierHeads.sync(views.messages, views.removals, views.windowOptions ? views.windowRoots : null);
  const messages = feedMessages();
  for (const [id, entry] of messageEntries) if (!messages.has(id)) {
    if (views.windowOptions) { windowEvictions.add(id); continue; }
    dropCardDocuments(entry); dropCardImages(entry); forgetReadEntry(entry);
    entry.remove(); messageEntries.delete(id);
  }
  if (views.windowOptions) releaseWindowReferences();
}
function stackMessages() {
  if (views.directMessages) return paintDirectMessages();
  syncDossierHeads(); feedOf().arrange(); paintDossierSourceStatus(); paintWindowGaps(); paintDossierGaps(); paintSubmittedWriting();
}
function paintStarredStatus() {
  const line = $('starred-status'), words = $('starred-status-words'), retry = $('starred-retry');
  const hidden = Boolean(topicUnavailable || authorityReviewPending() || !views.starredPending), quiet = !views.starredError;
  if (line.hidden !== hidden) line.hidden = hidden;
  if (line.classList.contains('sr-only') !== quiet) line.classList.toggle('sr-only', quiet);
  const said = views.starredError ? 'Could not finish loading starred dossiers. ' : 'Loading starred dossiers…';
  if (words.textContent !== said) words.textContent = said;
  if (retry.hidden !== quiet) retry.hidden = quiet;
  retry.onclick = () => { views.resetStars(); freshness?.request({ retry: true }); };
}
// The fallback is a real canonical dossier route, guarded by the same writing
// preservation as all other in-app links. No source body is inferred here.
function dossierSourceNotice(root, state, linkWords, message = null) {
  const line = node('span', undefined, 'dossier-source-status');
  line.setAttribute('role', 'status');
  line.dataset.dossierSource = root; line.dataset.sourceState = state;
  line.classList.toggle('sr-only', state === 'loading');
  const link = node('a', linkWords);
  link.href = routeHref({ kind: 'topic', id: topic.id, message: root });
  link.onclick = event => { event.preventDefault(); event.stopPropagation(); run(() => openSource({ kind: 'message', id: root }, link)); };
  const words = { loading: 'Loading first message… ', error: 'Could not load first message. ', refused: 'First message unavailable. ', missing: 'First message unavailable. ' };
  line.append(node('span', message ?? words[state]));
  if (state !== 'loading') {
    if (message) line.append(' · ');
    line.append(link);
  }
  if (state === 'error') {
    const retry = node('button', 'Retry'); retry.type = 'button';
    retry.onclick = event => { event.stopPropagation(); refreshDossierHeads(root); stackMessages(); };
    if (message) line.append(' · ');
    line.append(retry);
  }
  return line;
}

function paintDossierSourceStatus() {
  const list = $('messages'), shown = new Set();
  const stale = new Set(list.querySelectorAll('.dossier-source-status'));
  const show = (parent, root, state, linkWords, message = null) => {
    const line = [...parent.children].find(child => child.dataset.dossierSource === root);
    if (line?.dataset.sourceState === state && (state === 'loading' || line.querySelector('a')?.textContent === linkWords) &&
        (!message || line.querySelector('span')?.textContent === message)) {
      stale.delete(line);
    } else parent.prepend(dossierSourceNotice(root, state, linkWords, message));
  };
  for (const stack of stackFeed?.state.stacks ?? []) {
    const record = dossierHeads?.records.get(stack.dossier);
    if (!record || record.state === 'available') continue;
    const entry = messageEntries.get(stack.id);
    if (!entry) continue;
    const label = stack.head.stack_position?.name?.text || 'this dossier';
    shown.add(stack.dossier);
    show(cardIn(entry), stack.dossier, record.state, `Reply in ${label}`);
  }
  // A held live reply has no card for the usual failed-source notice.
  for (const id of new Set([...(arrivalsForFeed ?? []), ...coldReplyIds])) {
    if (singleDossier?.enabled && views.messages.get(id)?.stack_position?.root_id !== singleDossier.root) continue;
    const item = views.messages.get(id), position = item?.stack_position, root = position?.root_id;
    if (!root || shown.has(root) || messageEntries.has(id)) continue;
    const state = dossierHeads?.records.get(root)?.state ??
      (views.removals?.get(root)?.kind === 'unsent' ? 'missing' : null);
    if (!['error', 'refused', 'missing'].includes(state)) continue;
    shown.add(root);
    const title = position.name?.text || openDossiers?.titleOf(root);
    const author = item.reply_to === root && displayActor(item.reply_to_author);
    const where = title ? `in “${title}”` : author ? `in a dossier from ${author}` : 'in a dossier';
    const failure = state === 'error' ? 'didn’t load' : 'is unavailable';
    show(list, root, state, 'Open', `A reply arrived ${where}, but its first message ${failure}.`);
  }
  for (const line of stale) line.remove();
}
function registerOneDossierWorkflow(view) {
  const feed = feedOf(), owner = registry, composer = inline, replies = cardReplies, topicId = topic.id;
  const target = () => !retired && registry === owner && topic?.id === topicId &&
    !owner.disposed && !topicUnavailable && !authorityReviewPending();
  const pendingClears = new Map();
  const clearNew = async (root, through) => {
    if (!target()) return null;
    const { authority_id, authority_epoch } = owner.runtime.current;
    const authority = { authority_id, authority_epoch };
    const key = JSON.stringify([root, through, authority]);
    let envelope = pendingClears.get(key);
    if (!envelope) {
      envelope = { v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(),
        kind: 'stack.clear_new', target: { message_id: root }, expected: { authority },
        args: { through_message_id: through } };
      pendingClears.set(key, envelope);
    }
    const receipt = await api.command(envelope, { onChecked: () => {
      if (pendingClears.get(key) === envelope) pendingClears.delete(key);
    } });
    if (receipt?.recorded === true && receipt.operation_id === envelope.operation_id) pendingClears.delete(key);
    if (receipt?.recorded !== true || receipt.operation_id !== envelope.operation_id || receipt.status !== 'committed' ||
        receipt.result?.topic_id !== topicId || receipt.result?.message_id !== root)
      throw Error(receipt?.error?.message || 'Putting this dossier away was not confirmed. Try again.');
    afterPaint(window, () => {
      if (!target()) return;
      return () => {
        if (!target()) return;
        attention?.refresh();
        openDossiers?.invalidate();
        freshness?.request();
      };
    });
    return receipt.result.cleared_new?.through;
  };

  let replyRoot = null, replyOpening = null, caught, caughtKey, loading, dockDrafts = false;
  const open = id => { if (target() && view.enabled) void Promise.resolve(view.open(id)).catch(status); };
  const wheelOptions = {
    authority: () => owner.runtime.current, command: (envelope, options) => api.command(envelope, options), status,
    bootstrap, topicId, viewer: bootstrap.actor, read: readRecordCover, nameOf: displayActor,
    openDestination, openComingUp,
    open: id => view.enabled ? open(id) : run(() => jumpOpenDossier(id, target)),
    reply: (row, opener) => run(() => replyToChoice(row, opener)),
    paintAttachments: (strip, files, source, current) => paintSentAttachmentTiles(strip, files,
      { source, topicId, api, instanceId: bootstrap.instance_id, current, notice: status }),
    current: inFeed => target() && !feed.noticePage && (inFeed ?
      !view.enabled && !shell.peopleFenced : view.enabled && !view.root && !view.waitingForCenter),
    feedRows: async (current, all = false) => {
      const rows = await (all ? openDossiers.wheelhouseRows(current) : openDossiers.feedSummary(current));
      if (!current()) return [];
      // A bounded summary is not a complete Dock snapshot. It cannot
      // confirm outstanding dismissal receipts for absent roots.
      return Array.isArray(rows) ? workflow.rows(view.rows(rows)) : rows;
    },
    hold: (paint, changingDepth) => holdFeedPanel(view.feedHost, paint, changingDepth),
    openDock: opener => openDossiers.open(openDossiers.heading, opener),
    pill: id => participantPill(views.participants.find(person => person.actor_id === id) ?? { actor_id: id }),
    context: inFeed => ({ rows: inFeed || view.loading ? null : workflow.rows(),
      topic, title: topic.title, participants: views.participants,
      readOnly: topic.archived || topic.replaced_by || outcomeReached }),
  };
  // The caught-up view still owns the Conversation topic's own summary.
  // Keep its schedule, pending writes and storage separate from the outcome.
  const topicSummary = new TopicWheelhouse(wheelOptions);
  const feedSummary = here.conversation ? new TopicWheelhouse({
    ...wheelOptions, topicId: undefined, workspaceId: topic.workspace_id, openDestination,
    pill: id => participantPill(outcomeMembers?.find(person => person.actor_id === id)
      ?? views.participants.find(person => person.actor_id === id) ?? { actor_id: id }),
    openDock: () => {
      if (panes.outline?.phone) shell.drawer?.open();
      panes.outline?.focus({ reading: true });
    },
    context: () => ({ title: here.title, participants: outcomeMembers ?? views.participants,
      readOnly: Boolean(outcomeReached || topic.archived || topic.replaced_by) }),
  }) : topicSummary;
  view.wheelhouse = view.enabled ? topicSummary : feedSummary;
  function syncReply(root) {
    if (root === replyRoot) return;
    const previous = replyRoot, opening = replyOpening = {};
    replyRoot = root;
    // A just-sent singleton can lose its bare framing after the menu's
    // paint. Give its newly centered card the same foot as a loaded one.
    const entry = root && messageEntries.get(root);
    if (entry?.closest('[data-center-dossier]')) {
      const item = feedMessages().get(root);
      if (item) menu?.paintCardReactions(cardIn(entry), item);
    }
    const afterFirstPaint = Boolean(previous && root);
    if (previous) {
      const presentation = owner.cards.get(previous), previousReply = replies.surface(presentation);
      if (previousReply?.root.closest('#inline-center-dossier-reply')) {
        const previousOpening = previousReply.opening;
        const close = () => {
          if (target() && owner.cards.get(previous) === presentation &&
              replies.surface(presentation) === previousReply && previousReply.opening === previousOpening)
            void replies.close(previous, { focus: false, releaseHost: true }).catch(status);
        };
        if (afterFirstPaint) afterPaint(window, () => close);
        else close();
      }
    }
    async function show(host) {
      if (!feed.list.hidden && !view.section()) return;
      if (!opening.mount) {
        opening.mount = document.createElement('div');
        host.replaceChildren(opening.mount);
      }
      if (opening.loading) return;
      const current = () => target() && view.root === root && replyOpening === opening &&
        opening.mount.isConnected && (feed.list.hidden || Boolean(view.section()));
      const open = () => replies.open(root, opening.mount, { focus: false, inlineHost: true, keepOpen: true });
      opening.loading = true;
      let resting = false;
      try {
        let p = await open();
        // Returning to a dossier before its previous pending editor finished
        // can share that read. Its original mount has already been replaced.
        if (!p && current()) p = await open();
        if (!p || !current()) return;
        const reply = replies.surface(p), field = reply?.field;
        if (!field) return;
        reply.enableReplyDestinations(composer);
        resting = field.value === '' && reply.editor?.draft?.attachments?.length === 0;
        // The reply can open before the dock loads. Keep the name through
        // subsequent composer paints without putting it in the empty field.
        const title = openDossiers?.titleOf(root) || feed.dossierName(root) || dossierPreview(p.source);
        reply.callbacks.replyLabel = title ? `Reply in ${title}` : 'Write a reply';
        field.placeholder = 'Write a reply…';
        field.setAttribute('aria-label', reply.callbacks.replyLabel);
        if (!composer.dossierPencilOpen && opening.focus === document.activeElement && !host.hidden)
          field.focus({ preventScroll: true });
      } catch (error) {
        if (current()) status(error);
      } finally {
        opening.loading = false;
        if (current()) composer.dossierReplyReady(resting);
      }
    }
    composer.setDossierReply(root && {
      root, show,
      get composer() { return replies.surface(owner.cards.get(root)); },
      fit() { this.composer?.bar.fit(); },
      focusWhenReady() { opening.focus = document.activeElement; },
    }, { afterFirstPaint });
  }

  const workflow = new OneDossierWorkflow({
    view, topic: topicId, queue: oneDossierQueueFor(document, bootstrap), clearNew,
    resumeSelection: () => startSingleDossier({ serial: landingSerial }),
    prepareLayout: root => {
      if (root && !target()) return;
      if (root && (newAbove.size || newBelow.size) && [...newAbove, ...newBelow.keys()].some(id =>
        messageEntries.get(id)?.closest('.reply-stack')?.dataset.dossier === root)) return;
      if (root && menu?.lit?.closest('.reply-stack')?.dataset.dossier === root) menu.light(null);
      feed.prepareDossierLayout(root);
    },
    preloaded: (root, departure) => {
      // Cached records alone can still require a foreground refill and a
      // full arrangement. Only promote a center laid out before this swipe.
      if (departure?.swipe && feed.preparedDossier?.dataset.dossier !== root) return false;
      const place = view.positions.get(root);
      return views.messages.has(root) && views.dossierPaging.replies.has(root) &&
        (!place?.id || views.messages.has(place.id));
    },
    // Closing the current dossier supersedes a slower Dock jump, just like opening another.
    cancelLanding: () => { landingSerial++; },
    cancelled: () => {
      if (target()) showDossierUndo(document, 'Swipe failed. Later actions were cancelled.',
        null, undefined, undefined, { tone: 'trouble' });
    },
    sameInteraction: () => {
      const gesture = dossierIntent, serial = landingSerial;
      return () => target() && dossierIntent === gesture && landingSerial === serial;
    },
    sameSelection: () => {
      const serial = landingSerial;
      return () => target() && landingSerial === serial;
    },
    trashedRoots: () => feed.state.trashedRoots,
    prepareArchive: root => target() && feed.prepareSingleDossierArchive(root),
    archive: (root, departure, restored) => target() && feed.archiveSingleDossier(root, restored, departure),
    undo: (restore, ready) => feed.remember(() => {
      if (target() && view.enabled) void Promise.resolve(restore()).catch(status);
    }, { kind: 'put-dossier-away', ready }),
    leaving: (root, departure, { trash = false, archived = false } = {}) => {
      // Queued Archive has no shelf replica yet. Only a kept star has a
      // surviving Dock row. Other archives and Trash fly to the corner.
      const dock = !trash && (!archived || feed.keepArchivedStarred && feed.state.starred.has(root));
      const node = dock ? view.flightTarget(root) : null;
      if (!node && !departure?.swipe) return;
      const options = { dock: () => node && target() && view.enabled && view.flightTarget(root) === node, viewport: true };
      if (!departure?.swipe) {
        feed.archiveShelf()?.fly(departure, root, node, null, options);
        return;
      }
      const landing = new Promise(resolve => {
        if (!feed.archiveShelf()?.fly(departure, root, node, resolve, options)) resolve(false);
      });
      holdAfterPaint(window, landing);
      landing.then(() => {
        if (target() && view.enabled) openDossiers.setCurrent(view.root, true);
      });
      return landing;
    },
    arrived: departure => {
      const section = view.section();
      if (!section) return;
      if (departure && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
        section.animate?.([{ opacity: .55 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
      // Focusing during the switch can lay out the old dossier before the
      // preloaded one paints. Leave any subsequent navigation or typing alone.
      const root = view.root, gesture = dossierIntent, serial = landingSerial;
      const still = () => target() && view.enabled && view.root === root &&
        dossierIntent === gesture && landingSerial === serial && section.isConnected;
      afterPaint(window, () => {
        if (!still()) return;
        const title = section.querySelector('.stack-head') ?? section;
        const place = view.positions.get(root);
        const entry = place?.id && messageEntries.get(place.id);
        const stop = entry && section.contains(entry) && entry.getClientRects().length ? cardIn(entry) ?? title : title;
        return () => {
          if (!still() || !stop.isConnected ||
              document.activeElement?.closest('input, textarea, select, [contenteditable]')) return;
          title.tabIndex = -1;
          stop.focus({ preventScroll: true });
        };
      });
    },
    onChange: choices => {
      if (!target()) return;
      if (view.enabled !== dockDrafts) {
        dockDrafts = view.enabled;
        openDossiers?.paint();
        openDossiers?.invalidate();
      }
      const wheelhouse = view.enabled ? topicSummary : feedSummary;
      if (wheelhouse !== view.wheelhouse || view.enabled && view.wheelhouse.visit?.feed) view.wheelhouse.clear();
      view.wheelhouse = wheelhouse;
      // Hidden tabs have no layout boxes. That is not a dismissal.
      if (view.enabled && (feed.list.hidden || topicAgents || topicKnowledgeHost)) return;
      const root = view.enabled && view.root && view.section() ? view.root : null;
      syncReply(root);
      // A live read may retire the center before a local dismissal or
      // answer finishes. Leave the next selection and Undo to its owner.
      const selected = view.root;
      if (choices && selected && !feed.noticePage && !workflow.pendingDeparture &&
          (!root || !view.canCenter(selected, view.inspectingKept))) {
        const same = workflow.sameSelection();
        // Capture readiness with the choices. The first list can finish
        // while a pending fold holds this callback.
        const needsSelection = choices.next || !view.dock.hasFullRows;
        feed.chain.then(() => {
          if (!same() || !workflow.centered(selected) || workflow.pendingDeparture || feed.noticePage || topicAgents || topicKnowledgeHost ||
              feed.trashPending(selected, 'stack.aside', 'aside') || feed.trashPending(selected, 'stack.trash', 'trashed') ||
              view.section() && view.canCenter(selected, view.inspectingKept)) return;
          const stack = feed.stackFor(selected);
          if (feed.holdingDoneChoice(selected) || stack && positionOf(stack)?.showingDoneAnswer) return;
          view.clear();
          if (needsSelection && !view.pendingJump) run(() => startSingleDossier());
        });
      }
      const waiting = choices && !view.root && !feed.noticePage && view.waitingForCenter;
      if (!waiting) {
        loading?.remove();
        loading = null;
      } else if (!loading?.isConnected) {
        loading = document.createElement('section');
        loading.className = 'one-dossier-loading';
        loading.setAttribute('role', 'status');
        loading.textContent = 'Loading dossier…';
        $('messages').insertBefore(loading, $('new-message-sheet'));
      }
      if (!choices || view.root || feed.noticePage || waiting) {
        if (view.feedHost && !view.enabled && !feed.noticePage) view.wheelhouse.showFeed(view.feedHost);
        else view.wheelhouse.clear();
        caught?.remove();
        caught = null;
        return;
      }
      const rows = view.loading ? null : workflow.rows();
      const counts = view.quietOpening?.counts;
      const count = rows?.length ?? counts?.open_dossiers ?? counts?.open;
      const summary = row => [row.root_id, row.title, row.wait_counts?.questions];
      const title = topicDisplayTitle(topic);
      const key = JSON.stringify([title, count, !rows, choices.next && summary(choices.next), choices.passed.map(summary)]);
      if (key === caughtKey && caught?.isConnected) {
        if (rows) view.wheelhouse.updateMap?.(rows);
        return;
      }
      caughtKey = key;
      const page = caughtUpDossierPage(document, { choices, open });
      // While nothing is centered the summary owns both new and passed
      // questions. Keep the ordinary arrival buttons only as a read fallback.
      if (caught?.isConnected && view.wheelhouse.visit)
        return view.wheelhouse.show(caught, page, { opening: !rows });
      if (caught?.isConnected) caught.replaceWith(page);
      else $('messages').insertBefore(page, $('new-message-sheet'));
      caught = page;
      if (!rows) view.wheelhouse.show(page, page, { opening: true });
      else afterPaint(window, () => {
        if (target() && caught === page && page.isConnected && !view.root && !view.loading)
          view.wheelhouse.show(page);
      });
    },
    failed: status,
  });
  feed.installOneDossierWorkflow(workflow);
  workflow.start();
}

// The page's reply stacks and what the person does to them, made with the first messages.
async function readRecordCover(view, args) {
  const paging = views?.dossierPaging, access = listAccessEpoch, sourceViews = views;
  if (!registry || !openDossierPage(paging, access)) return null;
  if (stackFeed?.singleDossierWorkflow?.flight) {
    await stackFeed.singleDossierWorkflow.flight;
    if (views !== sourceViews || !openDossierPage(paging, access)) return null;
  }
  let answer, failure;
  try { answer = await registry.cleanup.list(options => api.view(view, args, options)); }
  catch (error) { failure = error; }
  if (stackFeed?.singleDossierWorkflow?.flight) await stackFeed.singleDossierWorkflow.flight;
  await pressHold.over();
  if (views !== sourceViews || !openDossierPage(paging, access)) return null;
  if (failure) throw failure;
  return checkedView(answer, bootstrap.instance_id);
}
function feedOf() {
  const first = !stackFeed;
  stackFeed ??= new StackFeed({ list: $('messages'), messages: feedMessages, viewer: bootstrap.actor, instanceId: bootstrap.instance_id,
    readNamed: (name, args, { whileBusy } = {}) => api.view(name, args, { readClass: 'foreground', whileBusy }),
    authority: () => registry.runtime.current,
    // The page's own act, once Core answers it, tells the Reader's neighbours whether it could have moved them (item 426).
    beginTiming,
    send: async (envelope, timing, recovery) => {
      const receipt = await api.command(envelope, { timing, ...recovery });
      if (receipt?.status === 'committed') views.ownAct(envelope.kind, receipt.result);
      return receipt;
    },
    quiet: item => agentTalk(item, bootstrap.actor, bootstrap.actor_kind, whisperPeople().kindOf), filterHost: $('agent-coordination-show'),
    keep: newOnPage, unread: newOnPage, headerUnread: views?.dossierPaging ? dossierForYou : undefined,
    acted: clearVisitNew, captureArchive: captureArchiveReading,
    captureEmptyReply: id => cardReplies?.captureEmpty(id),
    closeReplyToFold: (id, finish) => cardReplies?.close(id, { focus: false, finish }),
    nameOf: id => (id === bootstrap.actor ? 'You' : displayActor(id)),
    actorName: displayActor,
    newest: (stack, mark) => run(() => openDossierNew(stack, mark, views?.dossierPaging ? dossierForYou : newOnPage)),
    landReply: (id, { highlight = false } = {}) => run(() => landOnMessage(id, { exact: true, highlight })),
    landStar: (id, starRoot, current) => landOnMessage(id, { exact: true, cardOnly: true, highlight: true, starRoot, current }),
    starReadCurrent: () => {
      const serial = ++windowReadSerial, access = listAccessEpoch;
      return () => serial === windowReadSerial && access === listAccessEpoch;
    },
    exchangeEntry: (entry, item, show, messages) => messageCards.setShown(entry, item, show, messages),
    openCover: views?.dossierPaging ? (sheet, opener) => messageWindows?.openCover(sheet, { opener }) : null,
    coverSlot: (sheet, details) => messageWindows?.coverSlot(sheet, details),
    floatingEntry: id => messageWindows?.entryOf(id) ?? null,
    heldReply: () => {
      const place = activeWritingPlace();
      const writing = place?.body ? null : writtenMessageId(place);
      return writing ?? heldReadingCard?.closest('.message-card')?.dataset.id;
    },
    writingSource: id => reader?.dialog.open &&
      [reader.source?.source_ref, reader.mode === 'reply' ? reader.editor?.sourceRef : null]
        .some(source => source?.kind === 'message' && source.id === id),
    exchangeHref: summary => routeHref(exchangeDestination(summary)),
    continueExchange: (event, summary) => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      run(() => {
        const target = exchangeDestination(summary);
        return target.id === topic.id ? jumpOpenDossier(target.message) : openDestination(target, summary.continues_title);
      });
    },
    pendingEdit: item => messageEditChoice(item),
    showPendingCard: (id, pointerType) => {
      const entry = messageEntries.get(id), item = feedMessages().get(id);
      if (!entry?.isConnected || entry.hidden || Object.hasOwn(entry.dataset, 'exchangePlaceholder') || !item) return;
      const card = cardIn(entry);
      if (pointerType !== 'touch') card.focus({ preventScroll: true });
      menu?.light(entry);
      const current = () => {
        const latest = feedMessages().get(id);
        return !retired && !topicUnavailable && !entry.hidden && messageEntries.get(id) === entry &&
          latest && !latest.removal && !latest.withdrawal && revisionOf(latest) === revisionOf(item);
      };
      return run(() => cardScroll.showFull(card, item, current));
    },
    archiveTopic: topic?.id, keepArchivedStarred: Boolean(views?.dossierPaging), dockShortcuts: Boolean(views?.dossierPaging),
    tagArchived: bootstrap.actor_kind === 'human' ? railDossierTagChoice : null,
    tagSwitches: bootstrap.actor_kind === 'human' && topic?.id
      ? { choose: chooseRailTag, picked: () => railTag, learnCount: learnRailTagCount, readCounts: taggedDossierCounts } : null,
    dossierNotice: views?.dossierPaging ? showOpenDossierUndo : null,
    doneFiling: addDoneFiling,
    archiveFiling: (item, at, title) => wikiFilingChoice(item, at, title),
    focusOpenHeading: views?.dossierPaging ? () => openDossiers?.focusHeading() : null,
    foldArchive: root => openDossiers?.foldArchive(root),
    keptDossierRow: root => openDossiers?.visibleRailRow(root),
    keptSwipeArrival: root => openDossiers?.beginKeptSwipe(root),
    currentDossier: views?.dossierPaging ? root => openDossiers?.setCurrent(root) : null,
    unsent: id => views?.removals.get(id)?.kind === 'unsent',
    starsChanged: () => {
      if (!views?.dossierPaging) return;
      openDossiers?.invalidate();
      stackFeed?.shelf?.refresh();
      refreshDossierCounts();
    },
    archiveCounts: () => views?.dossierPaging?.counts,
    pageEnd: () => views?.dossierPaging ? windowGapHost : null,
    readCoverRevisions: args => readRecordCover('dossier_cover_revisions', args),
    readCoverRevision: args => readRecordCover('dossier_cover_revision', args),
    earlierReplies: root => {
      const cursor = views?.dossierPaging?.replies.get(root);
      if (cursor) return {
        cursor, waiting: views.dossierPaging.waitingAsks?.get(root),
        load: () => run(() => loadDossierMembers(root, cursor)),
        loadWaiting: (ids, current) => run(() => loadDossierMembers(root, null, ids, current)),
      };
    },
    landArchive: (id, loaded) => {
      panes.things?.leave();
      return run(() => landOnMessage(id, { dossier: !loaded, exact: true }));
    },
    refreshPositions: () => views.readPositions((name, args) => api.view(name, args)), arranged: stacksRedrawn,
    hold: (paint, act, options) => keepListAnchor(paint, act, options), navigate: () => releaseTopArrivals(), press: pressHold,
    status, line: () => pageToasts ? pageToasts.textFor(stackFeed) : $('app-status'), reread: () => { freshness?.invalidate('acts', 0, true); freshness?.request(); }, reply: (id, card) => run(() => replyInCard(id, card)),
    thumb: (item, on) => menu?.thumb(item, on), thumbPending: id => reactions?.pending.get(id) ?? null,
    redrawn: () => { paintReaderStar(); paintReaderAside(); paintReaderTitle(); paintMessageUpdates(); }, home: $('new-message-sheet'),
    replyToDossier: (item, anchor) => run(() => openDossierReply(item, anchor)),
    canReplyToDossier: () => !topic?.archived && !topicUnavailable && !outcomeReached,
    menu: openTopicDossierMenu,
    // A dossier's folder wears its first poster's colour, as their cards do: an agent's, in the reader's colours (item 477).
    colorOf: item => messageColor(item, bootstrap.actor, colorShown) });
  if (first && singleDossier?.enabled) stackFeed.singleDossierRoot = singleDossier.root;
  return stackFeed;
}
function exchangeDestination(summary) {
  return { ...topicTarget(summary.continues_topic ?? topic.id, summary.continues_in), land: 'dossier' };
}
function dossierDestinations(target, closeFloating) {
  const open = popup => {
    if (!closeFloating) return window.open(target.href, '_blank', popup ? 'popup,noopener,noreferrer' : 'noopener,noreferrer');
    // With noopener, even a successful open returns null. Keep the floating
    // dossier on a blocked open and sever the opener before navigating.
    const other = window.open('about:blank', '_blank', popup ? 'popup' : '');
    if (!other) return status('Allow pop-ups to open this dossier.');
    other.opener = null;
    other.location.replace(target.href);
    closeFloating();
  };
  return [
    { key: 'open-tab', label: 'Tab', glyph: 'openpage', act: () => open(false) },
    { key: 'open-window', label: 'Window', glyph: 'openpage', act: () => open(true) },
  ];
}
function dossierCoverChoice(item, stack) {
  // Withdrawing the opening question leaves an independent cover in place.
  if (item.withheld || item.removal || !coverWritingAvailable(item.topic_id)) return null;
  const update = dossierCoverUpdateMenuItem(document, stack, displayActor);
  if (!update) return null;
  const roster = openDossiers;
  return { ...update, key: COVER_REQUEST_KEY, act: async () => {
    if (roster !== openDossiers || !coverWritingAvailable(item.topic_id)) return;
    await update.act();
    const { error } = update.state();
    if (error && roster === openDossiers) status(Error(error));
  } };
}
function openTopicDossierMenu(item, anchor, first = [], at = null, closeFloating = null) {
  const stack = stackFeed?.stackFor(item.id);
  if (!stack || stack.dossier !== item.id) return;
  const putAway = singleDossier?.enabled && singleDossier.root === stack.dossier;
  const cover = anchor.closest('.message-window')?.querySelector('[data-cover-window-source]') ??
    anchor.closest('.reply-stack')?.querySelector(':scope > .dossier-cover') ??
    messageWindows?.findCover(item.id);
  const items = sharedMessageMenuItems(item, { anchor, dossier: true });
  const refresh = dossierCoverChoice(item, stack);
  const copy = menu?.copyChoice?.(item, { say: anchor, cover });
  const target = new URL(routeHref({ ...topicTarget(item.topic_id, item.id), land: 'dossier' }), location.href);
  const choices = items.flatMap(choice => {
    if (choice.key === COVER_REQUEST_KEY) {
      if (refresh) return [];
      if (choice.state) {
        return [{ ...choice, awaiting: choice.state().busy, act: async () => {
          await choice.act();
          const { error } = choice.state();
          if (error) status(Error(error));
        } }];
      }
    }
    if (choice.key === 'keep-dossier') return [];
    if (choice.key === 'aside') return [{ ...choice, keys: choice.glyph === 'archive' ? ARCHIVE_KEYS : '' }];
    if (choice.key === 'File to wiki…') return [{ ...choice, glyph: 'knowledge', keys: FILE_TO_WIKI_KEYS }];
    if (choice.key === 'Copy Link') return [{ ...choice, act: () => run(() => copyLinkOnPage(target.href)) }];
    if (choice.label === 'Retract' || choice.label === 'Unsend')
      return [{ ...choice, key: 'retract-opening', glyph: 'trash' }];
    return [choice];
  });
  if (putAway || stackFeed?.canKeepDossier(stack)) {
    choices.push({ key: 'keep-dossier', label: putAway ? 'Put away · stays in Dossiers' : 'Close · stays in Dossiers',
      glyph: 'close', keys: '⌘→', act: () => putAway ? stackFeed.putDossierAway(stack.dossier) : stackFeed.keepDossier(stack) });
  }
  if (refresh) choices.push(refresh);
  choices.push(...first.filter(choice => choice.key === 'move-up' || choice.key === 'move-down'));
  if (copy) choices.push(copy);
  if (!topicUnavailable && !outcomeReached && !topic?.archived && !choices.some(choice => choice.key === 'reply')) {
    const latest = first.find(choice => choice.label === 'Reply');
    if (latest) choices.push({ ...latest, key: 'reply' });
  }
  if (!item.withheld && !item.removal && !item.withdrawal) {
    if (!closeFloating && messageWindows?.desktop.matches && !document.documentElement.hasAttribute('data-touch-card-tools')) {
      const canFloat = cover || messageWindows.hasDossierWindow(item.id) || messageWindows.canOpenLoadedDossier(item.id);
      choices.push({ key: 'floating-window', label: 'Floating window', glyph: 'openpage', disabled: !canFloat,
        act: () => messageWindows.openDossierFromDock(item.id, undefined, anchor) });
    }
    choices.push(...dossierDestinations(target, closeFloating));
  }
  return openMessageMenu({ anchor, at, items: cardMenuActs(item, choices, anchor), label: 'This dossier',
    showRename: anchor === menu?.buttons?.more, sheet: true, fit: true });
}

// The topic's feed and its Team, drawn or not, with any other
// parts of the page named. The New message sheet rests in the feed, just above
// More (item 465), and a dialog in a box that is not drawn shows nothing, up
// over the page or not: where the feed is not drawn (an outcome's page, Health,
// a topic the reader can no longer read) the sheet rests at the page's end
// instead, put back first if it was up in the feed, its writing kept
// (arrangeStacks, which takes it back above More once the feed is drawn).
function drawFeed(on, ...parts) {
  const sheet = $('new-message-sheet'), inFeed = $('messages').contains(sheet);
  if (stackFeed) {
    stackFeed.archiveAvailable = on;
    if (!on) stackFeed.cancelArchiveFlights();
    stackFeed.shelf?.setAvailable(on);
  }
  for (const id of ['messages', 'topic-people', ...parts]) $(id).hidden = !on;
  const floating = $('message-windows');
  const showWindows = on && floating.hasAttribute('data-feed-hidden');
  floating.toggleAttribute('data-feed-hidden', !on);
  if (showWindows) messageWindows?.placeDeferred();
  if (!on && windowGapHost) windowGapHost.hidden = true;
  reader?.keepReplyVisible();
  if (on) paintStarredStatus(); else $('starred-status').hidden = true;
  if (on === inFeed) return;
  if (!on && sheet.open) sheet.close();
  if (stackFeed) stackFeed.arrange(); else if (!on) $('main').append(sheet);
}
// Messages this visit opened in the Reader: each reads as read at once.
const openedIds = new Set();
function openedHere(id) {
  clearVisitNew(id);
  if (newBelow.delete(id)) paintNewBelow();
  if (openedIds.has(id)) return;
  openedIds.add(id); paintCardReading(id, feedMessages()); queueReadingPaint(id);
}
const newOnPage = item => !cardRead(item) || Boolean(visitNew?.has(item.id));
let visitPaintQueued = null;
function captureArchiveReading(root, through, projected = false) {
  const epoch = listAccessEpoch, topicId = topic?.id, instanceId = bootstrap.instance_id;
  const authority = { authority_id: registry.runtime.current.authority_id, authority_epoch: registry.runtime.current.authority_epoch };
  return captureArchivedNew({ root, through, messages: feedMessages, viewer: bootstrap.actor, marks, visit: visitNew, revisionOf,
    current: () => !retired && !topicUnavailable && !registry.disposed && !authorityReviewPending() &&
      epoch === listAccessEpoch && topic?.id === topicId && bootstrap.instance_id === instanceId &&
      registry.runtime.current.authority_id === authority.authority_id && registry.runtime.current.authority_epoch === authority.authority_epoch,
    changed: () => {
      paintReadChanges([...feedMessages().values()].filter(item => (item.stack_position?.root_id ?? item.id) === root && item.seq <= through).map(item => item.id));
      attention?.refresh();
      if (!projected && commitReload) run(commitReload);
    } });
}
// The batch owns its page/epoch, not whichever page is current when its
// microtask runs. Keep every affected id, including distinct coalesced clears.
function queueReadingPaint(id) {
  let batch = visitPaintQueued;
  if (!batch || batch.views !== views || batch.epoch !== listAccessEpoch) {
    batch = { views, epoch: listAccessEpoch, ids: new Set() }; visitPaintQueued = batch;
    queueMicrotask(() => {
      if (visitPaintQueued === batch) visitPaintQueued = null;
      if (retired || registry?.disposed || topicUnavailable || views !== batch.views || listAccessEpoch !== batch.epoch) return;
      paintReadChanges([...batch.ids]);
    });
  }
  batch.ids.add(id);
}
function paintReadChanges(ids) {
  if (views.directMessages) return;
  const messages = feedMessages();
  ids = [...new Set(ids)].filter(id => messages?.has(id));
  if (!ids.length) return;
  if (visitPaintQueued?.views === views && visitPaintQueued.epoch === listAccessEpoch) for (const id of ids) visitPaintQueued.ids.delete(id);
  keepListAnchor(() => {
    for (const id of ids) paintCardReading(id, messages);
    feedOf().updateReading(ids);
    paintMessageUpdates(ids);
    messageWindows?.paintReading();
  }, null, { openingActs: true });
}
function clearVisitNew(id) {
  if (!visitNew?.clear(id)) return;
  if (bootstrap.actor_kind === 'human') {
    newAbove.delete(id);
    if (newBelow.delete(id)) paintNewBelow();
    stackState($('messages')).waiting?.delete(id);
  }
  queueReadingPaint(id);
}
const cardRead = item => readNow(item, { viewer: bootstrap.actor, marked: marks?.state(item.id)?.marked === true, opened: openedIds.has(item.id) });
const dossierForYou = item => views?.unreadForDossier(item, marks?.state(item.id)?.marked === true);
// Each loaded card's read look, agent talk, reply arrow and the dots on the
// reader's own message while it waits for a reply, as they now stand.
function paintCardReading(id = null, messages = views?.messages) {
  if (views.directMessages) return;
  if (!views) return;
  const { kindOf } = whisperPeople();
  if (id === null) learnAnswered(messages, bootstrap.actor, kindOf);
  else if (messages.has(id)) learnAnswered(new Map([[id, messages.get(id)]]), bootstrap.actor, kindOf);
  const selected = id === null ? messageEntries.values() : [messageEntries.get(id)].filter(Boolean);
  for (const entry of selected) {
    if (Object.hasOwn(entry.dataset, 'exchangePlaceholder')) continue;
    const card = cardIn(entry), item = messages.get(card.dataset.id);
    if (!item) continue;
    const quiet = agentTalk(item, bootstrap.actor, bootstrap.actor_kind, kindOf);
    entry.dataset.talk = quiet ? 'agents' : '';
    paintReading(card, item, { read: cardRead(item), quiet, go: goToMessage });
    refreshFoldCue(card.querySelector(':scope > .message-fold-header'));
    paintAwaiting(card, item);
    paintOwnNoteFold(entry, item);
    // The shortcut is the card's last act, after its words and controls.
    paintNoteCorner(card, item, (id, opener) => run(() =>
      openSource({ kind: 'message', id }, opener, marks.capture(id), 'note')));
  }
}
// Local pending feedback changes no confirmed reading/stack state and does no
// feed scan or anchor capture. Reconciliation paints only the named card and
// its dossier's existing New marks; actual fold/line effects keep their owners.
function paintThumbMessage(id, pendingOnly = true, timing = null, endpoint = null) {
  if (!pendingOnly && pressHold.down) { pressHold.after('thumb:' + id, () => paintThumbMessage(id, false, timing, endpoint)); return; }
  const entry = messageEntries.get(id), item = feedMessages().get(id);
  const paint = () => {
    if (item && entry) {
      if (!pendingOnly) { paintCardReading(id, feedMessages()); stackFeed?.paintReactionReading(cardIn(entry)); }
      stackFeed?.paintFoldedThumb(cardIn(entry), item);
    }
    menu?.paintMessage(id, entry);
  };
  if (pendingOnly) paint(); else keepListAnchor(paint, entry ? { id, anchor: cardIn(entry) } : null);
  if (readerItem()?.id === id) paintReaderThumb$();
  if (endpoint && (entry?.isConnected || readerItem()?.id === id && reader.dialog.open)) timingCall(timing, 'endpoint', endpoint);
}
function revealLanding(target) {
  if (desktopTopicBar?.visible && $('messages').contains(target)) {
    // Nearest scrolling alone can leave the start of a tall card covered.
    revealSelection(target, { margin: 0, viewport: window.visualViewport });
  } else target.scrollIntoView({ block: 'nearest' });
}

// A message the page shows, brought into view: its stack opened first when it
// folds the message away, and its fold opened. A hidden structural question
// lands on its first visible dossier card. Null when no visible card is loaded.
function landOn(id, { full = false, waiting = false, question = false, windowOnly = false, open = false, windows = true, record = false } = {}) {
  const inWindow = windows ? messageWindows?.land(id, { waiting, question }) : null;
  if (inWindow || windowOnly) return inWindow ?? null;
  releaseTopArrivals();
  const entry = open ? messageEntries.get(id) : stackFeed.landingEntry(id);
  if (!entry || !windows && entry.closest?.('.message-window, [data-window-reference]')) return null;
  anchorHold = null;
  if (!open) {
    const card = opened(reveal(entry, { full, landing: true, ...(record && { record }) }));
    if (waiting && !card.getClientRects().length) return null;
    revealLanding(card);
    rememberListAnchor(true);
    return card;
  }
  if (entry.closest('.reply-stack')?.dataset.fold === 'open') {
    reveal(entry, { full: true, open: true });
  } else {
    reveal(entry, { full: true, open: true, landing: true });
  }
  const card = opened(messageEntries.get(id) ?? entry);
  revealSelection(card);
  return card;
}
// A rail landing can name a card outside the loaded page. Read only its
// anchored page, preserving the paging gap. With no visible card, the exact
// source opens through the ordinary Reader owner instead.
let landingSerial = 0;
const waitingLights = new WeakMap();
const feedAddresses = new WeakMap();
// The header can fill or a folded card can grow after a link lands.
// Keep the focused destination visible until the reader takes over.
function settleFeedAddress() {
  const target = document.activeElement, address = feedAddresses.get(target);
  if (!address || address.serial !== landingSerial || address.windowRequest !== windowReadSerial ||
      retired || topicUnavailable || !target.getClientRects().length) return;
  const box = target.getBoundingClientRect(), viewport = window.visualViewport;
  const bottom = viewport ? viewport.offsetTop + viewport.height : innerHeight;
  if (box.top >= feedViewportTop() - 1 && box.bottom <= bottom + 1) return;
  revealLanding(target);
  rememberListAnchor(true);
}
function lightWaitingCard(card) {
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  clearTimeout(waitingLights.get(card));
  card.classList.add('waiting-landing');
  const fade = card.getAnimations?.().find(animation => animation.animationName === 'waiting-landing-fade');
  if (fade) fade.currentTime = 0;
  waitingLights.set(card, setTimeout(() => {
    card.classList.remove('waiting-landing');
    waitingLights.delete(card);
  }, reduceMotion ? 2000 : 2100));
}
function drawnStarredRoot(id) {
  const stale = ['availability', 'topic', 'acts', 'dossier_move', 'removal:' + id, 'withdrawal:' + id];
  if (authorityReviewPending() || !freshness?.enabled || freshness.stopped || freshness.disposed || freshness.failures ||
      freshness.hasUnclassifiedContent() || stale.some(key => freshness.dirty.has(key))) return false;
  const item = views.messages.get(id), entry = messageEntries.get(id), list = $('messages');
  const section = entry?.closest('.reply-stack');
  return item?.topic_id === topic.id && item.stack_position?.root_id === id && !item.removal &&
    section?.dataset.stack === id && section.dataset.dossier === id &&
    entry.isConnected && list.contains(section) && !list.hidden &&
    !stackState(list).waiting.size && drawn(list, id);
}
// A confirmed message source can supply the anchor for an explicit reply
// as well as a navigation. Loading its page leaves the open Reader in place.
async function loadAnchoredMessagePage(id, { dossier = false, source = null, current, windowReadStart }) {
  const foreground = registry.cleanup.foreground();
  try {
    let cursor = Number.MAX_SAFE_INTEGER, args = { topic_id: topic.id, limit: 30 };
    if (dossier) { args.dossier_id = id; args.exchange_layout = true; }
    else {
      source ??= checkedView(await foreground.read(options => api.view('source', { kind: 'message', id }, options)), bootstrap.instance_id);
      if (!current()) return false;
      if (source.source_ref?.kind !== 'message' || source.source_ref.id !== id || source.topic_id !== topic.id ||
          !Number.isSafeInteger(source.seq) || source.seq < 1) throw Error('This message could not be found in this topic.');
      const root = source.dossier?.root_id;
      if (root && root !== id && views.dossierPaging) {
        // Even a resident root needs its dossier layout and continuation.
        // Fetch the exact member if it falls before that page.
        if (!await loadDossierMembers(root, null, null, current, { keepEarlier: views.messages.has(root) }) || !current()) return false;
        return views.messages.has(id) || await loadDossierMembers(root, null, id, current);
      }
      cursor = source.seq + 1;
      args = { ...args, audience: 'all', direction: 'before', cursor };
    }
    const page = checkedView(await foreground.read(options => api.view('topic_messages', args, options)), bootstrap.instance_id);
    if (!current()) return false;
    if (dossier && (!Array.isArray(page.items) || !page.items.some(item => item.id === id) || page.items.length > 100 ||
        page.items.some(item => item.stack_position?.root_id !== id))) throw Error('This dossier could not be confirmed.');
    windowTargets.add(id);
    try {
      // The addressed page supersedes a provisional feed layout even
      // when it includes a cursor. Its summaries cover the full exchanges.
      const groups = new Set(dossier
        ? page.items.filter(item => item.dossier_exchange?.labelled).map(item => item.dossier_exchange.id) : []);
      const grouped = groups.size > 1;
      const earlier = views.directMessages && !dossier && page.items[0]?.seq < Math.min(...[...views.messages.values()].map(item => item.seq));
      const applied = views.messagesPage(page, { anchored: true, cursor, windowReadStart, sparse: dossier,
        ...(earlier || dossier && views.dossierPaging ? { draw: false } : {}) });
      if (applied && earlier) {
        views.olderCursor = page.next_cursor;
        views.paintMessages();
      }
      if (applied && dossier) {
        views.dossierPaging?.replies.set(id, page.next_cursor);
        if (grouped) stackState($('messages')).exchangeViews.delete(id);
        if (views.dossierPaging) views.paintMessages();
      }
      return applied;
    }
    finally { windowTargets.delete(id); }
  } finally { foreground.release(); }
}

async function landOnMessage(id, { serial = ++landingSerial, current = () => true, dossier = false, exact = false,
  waiting = false, question = false, drawnStarredDossier = null, cardOnly = false, source = null, highlight = false, windowOnly = false, starRoot = null } = {}) {
  if (views.directMessages && !windowOnly) {
    if (!current() || serial !== landingSerial) return false;
    personPage.show('messages');
    return views.directMessages.jump(id, () => current() && serial === landingSerial);
  }
  const landingTopic = topic.id, landingViews = views;
  const accessEpoch = listAccessEpoch, generation = registry.generation, windowRequest = ++windowReadSerial, windowReadStart = views.windowKnowledge;
  const stillLanding = () => !retired && !registry.disposed && !topicUnavailable &&
    topic?.id === landingTopic && views === landingViews && accessEpoch === listAccessEpoch && serial === landingSerial &&
    windowRequest === windowReadSerial && current();
  const mine = () => stillLanding() && generation === registry.generation;
  if (!mine()) return false;
  const openExact = (withdrawn = false) => {
    if (windowOnly || !mine() || (cardOnly && !(starRoot && withdrawn))) return null;
    if (shell.drawer?.isOpen()) shell.drawer.close();
    return openSource({ kind: 'message', id }, document.activeElement, null, 'reply', null, { still: stillLanding });
  };
  const local = exact ? feedMessages().get(id) : null;
  if (local && ownWithdrawnQuestion(local, bootstrap.actor)) {
    return (!starRoot || local.stack_position?.root_id === starRoot) && Boolean(await openExact(true));
  }
  const reuseDrawn = dossier && typeof drawnStarredDossier === 'function' && drawnStarredDossier() && drawnStarredRoot(id);
  const resident = views.messages.get(id);
  const root = resident?.stack_position?.root_id;
  const missingRoot = root && root !== id && !views.messages.has(root) && !messageWindows?.isMoved(id);
  if ((dossier && !reuseDrawn) || missingRoot || !(resident || local && stackFeed.entryFor(id))) {
    if (!await loadAnchoredMessagePage(id, { dossier, source, current: mine, windowReadStart })) return false;
  }
  const inStarDossier = () => !starRoot || feedMessages().get(id)?.stack_position?.root_id === starRoot;
  if (!mine() || !inStarDossier()) return false;
  if (starRoot && ownWithdrawnQuestion(feedMessages().get(id), bootstrap.actor)) return Boolean(await openExact(true));
  const restoring = messageWindows?.restoreForLanding(id);
  if (restoring) await restoring;
  if (!mine() || !inStarDossier()) return false;
  if (starRoot && ownWithdrawnQuestion(feedMessages().get(id), bootstrap.actor)) return Boolean(await openExact(true));
  if (cardOnly && messageEntries.get(id)?.dataset.id !== id && stackFeed.landingEntry(id)?.dataset.id !== id) return false;
  // A loaded same-topic target can land during the rail's tap handler,
  // before its bubbling click closes the drawer and removes main's inertness.
  if (shell.drawer?.isOpen()) shell.drawer.close();
  // An authored withdrawal has no card in this reader's feed. Echo
  // activation still opens the exact original instead of selecting a reply.
  if (exact && ownWithdrawnQuestion(feedMessages().get(id), bootstrap.actor)) return Boolean(await openExact());
  const inWindow = landOn(id, { waiting, question, windowOnly: true });
  if (inWindow) {
    if (starRoot && (inWindow.dataset.id !== id || !inWindow.getClientRects().length)) return false;
    if (inWindow.dataset.questionSource) inWindow.tabIndex = -1;
    inWindow.focus({ preventScroll: true });
    if (starRoot && document.activeElement !== inWindow) return false;
    if (waiting || question || highlight) lightWaitingCard(inWindow);
    return true;
  }
  if (windowOnly) return false;
  if (stackFeed?.noticePage) leaveDockNotices();
  if (singleDossier?.enabled) {
    const position = feedMessages().get(id)?.stack_position;
    const root = position?.root_id;
    // Inspect a snoozed Ask outside the open rail without waking its dossier.
    const snoozed = question && Boolean(position?.aside_until_ms);
    // An address such as "latest" can own the initial landing instead of
    // the saved place. Its resident message may also be from a prefetch.
    if (!singleDossier.root && !starRoot && !cardOnly && !snoozed) {
      await startSingleDossier({ serial, explicit: root, current: mine });
      if (!mine()) return false;
      if (!root || singleDossier.root !== root) return !dossier && exact && Boolean(await openExact());
    } else {
      const prepared = root && prepareSingleDossier(root, mine);
      if (!(prepared === true || await prepared) || !mine()) return false;
      if (!await ensureSingleDossier(root, mine, prepared === true, snoozed))
        return !dossier && Boolean(await openExact());
    }
    if (!mine()) return false;
  }
  // A dossier address can name the very Ask that its cover already
  // shows. Preserve a direct message or Starred jump to the original card.
  const covered = dossier && !starRoot && !cardOnly && coveredLanding(messageEntries.get(id));
  if (question || covered) {
    releaseTopArrivals();
    const root = feedMessages().get(id)?.stack_position?.root_id;
    let target = covered || dossierSection(root)?.querySelector(`[data-question-source="${CSS.escape(id)}"]`);
    if (!target?.getClientRects().length) {
      const entry = stackFeed.landingEntry(id);
      if (entry?.dataset.id !== id) return Boolean(await openExact());
      target = opened(reveal(entry, { full: true, landing: true, record: true }));
      if (target?.dataset.id !== id || !target.getClientRects().length) return Boolean(await openExact());
    }
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    feedAddresses.set(target, { serial, windowRequest });
    revealLanding(target);
    rememberListAnchor(true);
    lightWaitingCard(target);
    return true;
  }
  if (waiting && stackFeed.landingEntry(id)?.dataset.id !== id) return Boolean(await openExact());
  const card = landOn(id, { full: true, waiting, record: Boolean(starRoot) });
  if (!card) return Boolean(await openExact());
  if (starRoot && (card.dataset.id !== id || !card.getClientRects().length)) return false;
  if (waiting) lightWaitingCard(card);
  else {
    card.focus({ preventScroll: true });
    if (dossier) feedAddresses.set(card, { serial, windowRequest });
    if (starRoot && document.activeElement !== card) return false;
    if (highlight) lightWaitingCard(card);
  }
  return true;
}
// An explicit wait jump can need the current bounded summary.
async function landOnTopicWait(message, serial = ++landingSerial, { fromHeader = false, preview = false } = {}) {
  const id = topic.id, access = listAccessEpoch;
  const current = () => !retired && !topicUnavailable && !registry.disposed && !authorityReviewPending() &&
    serial === landingSerial && topic?.id === id && listAccessEpoch === access;
  try {
    if (reader?.dialog.open) await reader.close('parent');
    if (!current() || reader?.dialog.open) return false;
    if (shell.drawer?.isOpen()) shell.drawer.close();
    showLine($('topic-navigation-status'), '');
    let waits = Object.values(views.dossierPaging?.agentAttention?.waiting_by_author ?? {});
    const isChecking = id => topic.asks?.some(ask => ask.message_id === id && ask.checking);
    const checking = message && isChecking(message);
    // A snoozed preview is absent from the active waits. Resolve only its
    // named source and never substitute a different wait from the badge.
    const coverWait = preview ? { first: await dossierRootForMessage(message), first_message_id: message } :
      message && !checking && waits.find(wait => wait.first_message_id === message && !wait.first_is_question);
    if (!current()) return false;
    let ask = coverWait ? null : (checking ? null : message) ?? firstActiveQuestionOf(topic, bootstrap.actor);
    // The topic can reread before the waiting projection. Resolve that badge
    // against the current waits when its cached source has moved into Checking.
    if (!ask && !coverWait && (topic.kind === 'conversation' || !waits.length ||
        isChecking(waits[0].first_message_id))) {
      const answer = checkedView(await registry.cleanup.list(options =>
        api.view('topic_dossier_counts', { topic_id: id }, options)), bootstrap.instance_id);
      if (!current()) return false;
      waits = Object.values(validDossierCounts(answer, id).waiting_by_author ?? {});
    }
    const wait = coverWait || (!ask && waits[0]);
    if (!ask && wait?.first_is_question) ask = wait.first_message_id;
    // A stale personal wait can disappear during the read. Only explicit
    // inspection may fall back to a question addressed to somebody else.
    if (!ask && !wait) ask = fromHeader ? topicQuestionOf(topic, bootstrap.actor) : firstActiveQuestionOf(topic, bootstrap.actor);
    if (ask) {
      // A Conversation Ask can be represented by its answer row on the cover.
      const question = fromHeader || topic.kind === 'conversation';
      if (await landOnMessage(ask, { serial, current, exact: true, waiting: !question, question })) return true;
    } else if (wait?.first) {
      const source = wait.first_message_id;
      const root = wait.first_dossier_source_id ? await dossierRootForMessage(source) : wait.first;
      if (!current()) return false;
      let inWindow;
      const landWindow = async () => {
        const restoring = messageWindows?.restoreForLanding(root);
        if (restoring) await restoring;
        if (!current()) return false;
        inWindow = messageWindows?.landCoverWait(root, source);
        return Boolean(inWindow);
      };
      const focusWait = line => {
        line.tabIndex = -1;
        line.focus({ preventScroll: true });
        if (line !== inWindow) line.scrollIntoView({ block: 'nearest' });
        lightWaitingCard(line);
        return true;
      };
      if (await landWindow()) return current() && focusWait(inWindow);
      if (!current()) return false;
      releaseTopArrivals();
      if (root && !views.dossierPaging && !views.messages.has(root)) {
        await loadAnchoredMessagePage(root, { dossier: true, current, windowReadStart: views.windowKnowledge });
      }
      if (!current()) return false;
      // Check the actual preview before switching away from the Wheelhouse.
      // The source message can outlive its acceptance or replacement.
      if (preview && singleDossier?.enabled) {
        if (!await prepareSingleDossier(root, current) || !current()) return false;
        const cover = coverOf(feedMessages().get(root));
        if (!pendingPayload(cover?.payload) || cover.payload.message_id !== source || cover.owner !== bootstrap.actor) {
          stayedWhy(Error('This preview is no longer waiting for you.'));
          return false;
        }
      }
      const landed = preview && singleDossier?.enabled
        ? await openSingleDossier(root, { serial, still: current, focus: false, restore: false, allowKept: true })
        : await landAtDossierHeader(root, null, null, { current, reveal: true, snoozed: preview, landWindow });
      if (landed) {
        if (!current()) return false;
        const cover = dossierSection(root)?.querySelector(':scope > .dossier-cover');
        const line = inWindow ?? cover?.querySelector(`[data-cover-wait-source="${CSS.escape(source)}"]`);
        if (!inWindow) revealCoverDetails(line);
        if (line?.getClientRects().length) return focusWait(line);
      }
    }
  } catch (error) {
    if (current()) stayedWhy(Error('The wait could not be opened. Try the question badge again.', { cause: error }));
    return false;
  }
  if (current()) stayedWhy(Error('The question or cover wait is no longer available to open.'));
  return false;
}
// The header New act is an in-feed open, never an editor navigation. Delivery
// reads alone leave the visit's New intact; only a confirmed explicit act earns
// openedHere. Keep an unknown request for an exact retry under the same authority.
const dossierNewFlights = new Map(), dossierNewReads = new Map();
let dossierNewSelection = 0;
function openDossierNew(stack, mark, unread = newOnPage) {
  const previous = dossierNewFlights.get(stack.id), epoch = listAccessEpoch;
  const task = (async () => {
    if (previous) await previous.catch(() => {});
    if (epoch !== listAccessEpoch) return;
    return readDossierNew(stack, mark, unread);
  })();
  dossierNewFlights.set(stack.id, task);
  return task.finally(() => { if (dossierNewFlights.get(stack.id) === task) dossierNewFlights.delete(stack.id); });
}
async function readDossierNew(stack, mark, unread = newOnPage) {
  if (topicUnavailable || authorityReviewPending() || registry.disposed ||
      $('reader').open || $('main').inert || document.visibilityState !== 'visible' || !document.hasFocus()) return;
  const selection = ++dossierNewSelection;
  const epoch = listAccessEpoch, topicId = topic.id;
  const authority = { authority_id: registry.runtime.current.authority_id, authority_epoch: registry.runtime.current.authority_epoch };
  const current = () => selection === dossierNewSelection && epoch === listAccessEpoch && topic?.id === topicId && !topicUnavailable && !registry.disposed &&
    !authorityReviewPending() && !$('reader').open && !$('main').inert && document.visibilityState === 'visible' && document.hasFocus();
  // Resolve the current dossier rather than the version captured by the header.
  const findDossier = () => stackState($('messages')).stacks.find(each => each.id === stack.id);
  const selectNew = dossier => {
    const fresh = messageWindows?.hasWindows ? [dossier.head, ...dossier.replies].filter(unread) : null;
    // The current stack already places edited and earlier replies where they read.
    return fresh?.some(item => messageWindows.isMoved(item.id)) ? fresh[0] : newestNew(dossier, unread);
  };
  let now = messageWindows?.hasWindows ? findDossier() : null;
  let selected = now && selectNew(now);
  // Feed landings also admit arrivals held above the visible page.
  if (!selected || !messageWindows?.isMoved(selected.id)) {
    releaseTopArrivals();
    now = findDossier();
    if (!now) return;
    selected = selectNew(now);
  }
  if (!selected) { await checkDossierNew($('messages'), now, mark); return; }
  const item = views.messages.get(selected.id);
  if (!item) return;
  const revision = revisionOf(item), act = marks.capture(item.id);
  const same = () => current() && views.messages.has(item.id) && revisionOf(views.messages.get(item.id)) === revision;
  const liveEntry = () => messageEntries.get(item.id);
  // Select the live node now, before loading whole words. Focus may already
  // be here (especially the head), so the green light is an explicit act.
  const select = (open = false) => {
    const live = liveEntry();
    if (!live?.isConnected) return null;
    const inWindow = landOn(item.id, { windowOnly: true });
    const card = inWindow ?? opened(open ? reveal(live, { full: true, open: true, landing: true }) : live);
    if (!inWindow) revealSelection(card);
    card.focus({ preventScroll: true });
    if (inWindow) lightWaitingCard(card);
    else menu?.light(live);
    return card;
  };
  let card = select(true);
  if (!card || !await cardScroll.showFull(card, item) || !same() ||
      (item.preview && cardScroll.revisions.get(item.id) !== revision)) return;
  const after = liveEntry(), afterCard = after && opened(after);
  // A later user action owns focus. Compare against the chosen message,
  // never the dossier head that the click's capture listener focused.
  if (!afterCard?.isConnected || (document.activeElement !== card && document.activeElement !== afterCard)) return;
  card = select();
  if (!card || !onScreen(card) || drawnRevision(card.querySelector(':scope > .message-preview')) !== revision) return;
  const key = JSON.stringify([topicId, item.id, revision, authority]);
  let envelope = dossierNewReads.get(key);
  if (!envelope) {
    envelope = { v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(), kind: 'topic.read_through',
      target: { topic_id: topicId }, expected: { authority },
      args: { from_seq: item.seq, seq: item.seq, seen_revisions: { [item.id]: revision } } };
    dossierNewReads.set(key, envelope);
  }
  const receipt = await api.command(envelope, { onChecked: () => {
    if (dossierNewReads.get(key) === envelope) dossierNewReads.delete(key);
  } });
  // A recorded refusal ends this operation too; a later explicit press is
  // a new act. Only an unconfirmed attempt retains its exact request.
  if (receipt?.recorded === true && receipt.operation_id === envelope.operation_id) dossierNewReads.delete(key);
  if (receipt?.recorded !== true || receipt.operation_id !== envelope.operation_id || receipt.status !== 'committed' ||
      receipt.result?.topic_id !== topicId || receipt.result.from_seq !== item.seq || receipt.result.seq !== item.seq)
    throw Error('Reading this message was not confirmed. Press New to try again.');
  if (receipt.result.seen_revisions?.[item.id] !== revision) return;
  if (!same()) return;
  if (act) {
    const { envelope: clearing } = marks.envelope(act.messageId, false, act.revision);
    const clear = await marks.send(act.messageId, false, act.revision);
    if (clear?.recorded !== true || clear.operation_id !== clearing.operation_id || clear.status !== 'committed' ||
        clear.result?.message_id !== item.id || clear.result.mark_revision !== act.revision + 1)
      throw Error('The unread mark changed or could not be cleared. Press New to try again.');
  }
  if (!same()) return;
  const keepSelection = document.activeElement === card;
  views.confirmDossierReading?.({ from: item.seq, through: item.seq, revisions: new Map([[item.id, revision]]) }, receipt);
  openedHere(item.id); paintReadChanges([item.id]);
  // Re-acquire after the receipt redraw, without stealing a later focus.
  if (keepSelection) select();
  attention?.refresh();
  if (commitReload) run(commitReload);
}

// A message a link on the page names (the person's reply, or a tag's), opened
// in the Reader from its card, landing only once that open succeeds; one not loaded opens alone.
function goToMessage(id) {
  const entry = messageEntries.get(id), card = entry && cardIn(entry);
  // Opened as its card's click opens it; a click on the card itself would only light it on a phone (message-menu.mjs).
  run(() => openSource({ kind: 'message', id }, card || document.activeElement, card ? marks.capture(id) : null, 'reply', null, { land: true }));
}
// Every loaded card, the participants and the Reader's page, in the reader's colors as they now stand.
function paintAgentColors() {
  for (const entry of messageEntries.values()) {
    const card = cardIn(entry), item = views?.messages.get(card.dataset.id);
    if (item) paintCardColor(card, item, bootstrap.actor, colorShown);
  }
  topicPins?.forEachCard((card, item) => paintCardColor(card, item, bootstrap.actor, colorShown));
  // A dossier's folder wears its first poster's colour (item 477).
  paintFolderColors($('messages'));
  if (reader?.source && !registry?.current?.sourceUnavailable) reader.paintTone(reader.source);
  if (topic && views?.participants) paintParticipants(topic, views.participants);
  else participantsPanel?.paint();
  if (directoryPeople.length) fillNames($('directory-names'), directoryPeople, personChoice);
  topicAgents?.page?.paintIdentityColors();
}
// A person's or agent's color picker opens under their name. Closing it gives
// the focus to back. The choices are read first if the page has not read them.
async function pickColor(id, anchor, back = anchor, kind = 'agent') {
  if (id === bootstrap.actor) return;
  if (!colors.loaded) await colors.load('foreground').catch(error => { throw Error('The colors could not be read. Try again.', { cause: error }); });
  const own = defaultColor(id, kind);
  return openColorPicker({ anchor, back, agent: displayActor(id), palette: colors.palette, chosen: colors.chosen(id), own,
    resetLabel: own === null ? 'No color' : `Default (${own})`, choose: color => colors.choose(id, color) });
}
// Keep a participant's name button across repaints so the picker can restore focus.
const participantNames = new Map();
function participantName(person, label = actorName(person)) {
  if (person.actor_id === bootstrap.actor) return null;
  let name = participantNames.get(person.actor_id);
  if (!name) {
    name = node('button'); name.type = 'button';
    name.setAttribute('aria-haspopup', 'dialog');
    name.onclick = () => run(() => pickColor(person.actor_id, name, name, person.kind));
    participantNames.set(person.actor_id, name);
  }
  if (name.textContent !== label) name.textContent = label;
  name.className = 'pill-name';
  return name;
}
const topicTeamNames = new Map(), topicTeamBadges = new Map();
function topicTeamName(person, label, visiting) {
  // Topic participants can belong to another outcome. Use the members the
  // page already reads for addressing before offering a Team destination.
  const id = person.actor_id, agent = person.kind === 'agent';
  const onHeader = desktopTopicBar?.active;
  if (!person.outside && !outcomeMembers && !onHeader) return null;
  const onTeam = outcomeMembers?.some(member => member.actor_id === id) ?? false;
  const mayAddress = onHeader && id !== bootstrap.actor && person.enabled !== false;
  if (!onHeader && !onTeam && !agent) return participantName(person, label);
  let name = topicTeamNames.get(id);
  if (!name) {
    name = node('button', label, 'pill-name');
    name.type = 'button';
    topicTeamNames.set(id, name);
  }
  if (person.outside === true) {
    if (name.outsideLabel !== label) { name.textContent = label; name.outsideLabel = label; }
    appendOutside(name, person);
    name.refreshAction = () => name.setAttribute('aria-haspopup', 'dialog');
    name.refreshAction();
    name.onclick = () => run(() => showOutsideAgentCard(id, person.topic_id, name));
    return name;
  }
  if (onTeam) name.dataset.topicTeam = id;
  else delete name.dataset.topicTeam;
  name.toggleAttribute('data-topic-pill-menu', onHeader);
  name.pillMenuPerson = { person, label, visiting, onTeam };
  if (onHeader) name.setAttribute('aria-keyshortcuts', 'ContextMenu Shift+F10');
  else name.removeAttribute('aria-keyshortcuts');
  if (name.textContent !== label) name.textContent = label;
  const addresses = () => mayAddress && !topicAgents;
  const agentsHeader = () => onHeader && topicAgents && !person.seat_ended;
  name.refreshAction = () => {
    if (agent && onTeam) paintTopicAgentAttention(name, views?.dossierPaging?.agentAttention);
    else if (!agent && !onTeam && !addresses()) name.setAttribute('aria-haspopup', 'dialog');
    else name.removeAttribute('aria-haspopup');
    if (onHeader) name.setAttribute('aria-haspopup', 'menu');
  };
  name.onclick = event => {
    if (!outcomeMembers || !topic || retired || event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const fromMore = desktopTopicBar?.popup?.contains(name);
    const opener = fromMore ? desktopTopicBar.more : name;
    if (addresses()) {
      if (inline?.popAddressed(id, agent ? 'ask' : 'tell', opener) && fromMore) desktopTopicBar.closeMore(false);
      return;
    }
    if (!agent && !onTeam) return run(() => pickColor(id, name, name, person.kind));
    if (fromMore) desktopTopicBar.closeMore(false);
    if (agent) return run(() => agentsHeader()
      ? showTopicAgents({ member: id, opener, returnToAgents: true })
      : showTopicAgents({ gridMember: id, opener }));
    if (onTeam) return run(() => openDestination({ kind: 'team', id: topic.workspace_id, member: id }, label));
  };
  if (agent) {
    name.dataset.topicAgent = id;
    name.toggleAttribute('data-visiting', visiting);
    name.oncontextmenu = onHeader ? null : event => {
      event.preventDefault();
      if (onTeam) run(() => showTopicAgents({ member: id, opener: name, setup: true }));
      else run(() => pickColor(id, name, name, person.kind));
    };
    if (!onTeam) {
      name.removeAttribute('data-agent-unread');
      name.removeAttribute('aria-label');
      delete name.dataset.agentWaiting;
    } else if (!topicTeamBadges.has(id)) {
      const badge = node('button', '', 'pill-wait-count');
      badge.type = 'button';
      badge.onclick = () => run(() => jumpTopicAgentQuestion(id));
      topicTeamBadges.set(id, badge);
    }
  }
  name.refreshAction();
  return name;
}

function jumpTopicAgentQuestion(id) {
  const target = topicAgentWaiting(id)?.first_message_id;
  if (target && closeTopicAgents(false)) return landOnMessage(target, { question: true, exact: true });
}

function openTopicPillMenu(name, subject = name.pillMenuPerson, returnToFeed = null) {
  const panel = participantsPanel, bar = desktopTopicBar;
  const { person, label, visiting, onTeam } = subject;
  const id = person.actor_id, agent = person.kind === 'agent';
  const current = () => name.isConnected && participantsPanel === panel && bar.active && panel.topicAdd.current();
  if (!current()) return;
  const fromMore = bar.popup?.contains(name);
  const opener = fromMore ? bar.more : name;
  const go = (act, { closeMore = false } = {}) => () => run(() => {
    if (!current()) return;
    if (fromMore || closeMore) bar.closeMore(fromMore);
    return act();
  });
  const address = intent => go(() => {
    if (closeTopicAgents(false)) inline?.popAddressed(id, intent, returnToFeed ?? opener, { explicit: true });
  });
  const items = [];
  if (id !== bootstrap.actor && person.enabled !== false && !person.seat_ended) {
    items.push({ label: `Ask ${label}…`, glyph: 'waits', act: address('ask') },
      { label: `Whisper ${label}…`, glyph: 'lock', act: address('whisper') });
  }
  if (id !== bootstrap.actor) {
    const own = defaultColor(id, person.kind);
    items.push({ swatches: {
      palette: () => colors.loaded ? colors.palette : null,
      chosen: () => colors.chosen(id),
      own, resetLabel: own === null ? 'No color' : `Default (${own})`,
      load: () => colors.load('foreground'),
      choose: color => current() && colors.choose(id, color),
      listen: paint => colors.listen(paint),
    } });
  }
  if (agent && !person.seat_ended) {
    if (!visiting && name.dataset.agentWaiting) {
      items.push({ label: `Go to its question for you (${name.dataset.agentWaiting})`, glyph: 'waits',
        act: go(() => jumpTopicAgentQuestion(id)) });
    }
    if (onTeam) {
      items.push({ label: 'Open its page', glyph: 'openpage',
        act: go(() => showTopicAgents({ member: id, opener, returnToAgents: Boolean(topicAgents) })) });
    }
    if (!visiting) {
      if (agentHasWindowCard(id)) items.push({ label: 'Open its card in a window', glyph: 'layout',
        act: go(() => { if (closeTopicAgents(false)) openWindowAgentCard(id, () => opener); }) });
      items.push({ label: 'Show in Agents', glyph: 'agents',
        act: go(() => showTopicAgents({ gridMember: id, opener })) });
    }
  }
  if (person.kind === 'human' && bootstrap.people_admin === true) {
    items.push({ label: 'People settings', glyph: 'settings',
      act: go(() => openDestination({ kind: 'people', person: id }, 'People settings', opener), { closeMore: true }) });
  }
  const canOpenAgentSettings = () => agent &&
    outcomeMembers?.some(member => member.actor_id === id && member.can_edit_setup === true);
  if (canOpenAgentSettings()) {
    items.push({ label: 'Agent settings', glyph: 'settings',
      act: go(async () => {
        if (!canOpenAgentSettings()) return status('Agent settings are no longer available.');
        const workspace_id = topic.workspace_id;
        const gesture = readingGesture;
        const setup = await pipelineView('workspace_team_agent_setup', { workspace_id, actor_id: id, limit: 1 });
        if (!current() || gesture !== readingGesture) return;
        if (setup.workspace_id !== workspace_id || setup.actor_id !== id || setup.can_edit_setup !== true)
          return status('Agent settings are no longer available.');
        return showTopicAgents({ member: id, opener, setup: true, returnToAgents: Boolean(topicAgents) });
      }, { closeMore: true }) });
  }
  if (!visiting) items.push({ label: 'Copy @name', glyph: 'copy',
    act: go(() => copyText(`@${actorName(person)}`).then(copied => status(copied ? 'Name copied.' : COPY_REFUSED, copied ? 'done' : 'trouble', 'copy-name'))) });
  if (id !== bootstrap.actor && (visiting ? panel.mayAdd : panel.manage)) {
    const settled = () => {
      const fallback = name.getClientRects().length ? name : bar.more?.getClientRects().length ? bar.more : bar.feedTab;
      fallback?.focus({ preventScroll: true });
    };
    items.push(visiting ? {
      label: followTopicLabel(label), description: followTopicDescription, glyph: 'person-add',
      act: go(() => panel.changeTopic(person, true, { settled })),
    } : {
      label: 'Remove from topic', glyph: 'drop', separator: true,
      act: go(() => {
        settled();
        // Place the notice outside the header's layer so floating windows cannot cover Undo.
        return panel.changeTopic(person, false, { settled, undo: {
          duration: 6000, words: `Removed ${label} from this topic`, host: $('main'),
        } });
      }),
    });
  }
  return openMessageMenu({ anchor: name, items, label: 'People pill actions', fit: true, requirePress: true, restoreOnOutside: true });
}

function refreshTopicPillActions() {
  // Switching tabs changes the buttons' actions while keeping the fitted row.
  for (const name of topicTeamNames.values()) name.refreshAction();
}
function paintTopicAgentAttention(name, counts) {
  const id = name.dataset.topicTeam;
  const unread = Object.hasOwn(counts?.unread_by_author ?? {}, id) ? counts.unread_by_author[id] : 0;
  const wait = Object.hasOwn(counts?.waiting_by_author ?? {}, id) ? counts.waiting_by_author[id] : null;
  const badge = topicTeamBadges.get(id);
  const words = [];
  name.toggleAttribute('data-agent-unread', Number.isSafeInteger(unread) && unread > 0);
  if (name.hasAttribute('data-agent-unread')) words.push(`${unread} unread`);
  if (badge) {
    const visible = Boolean(wait?.first_message_id && Number.isSafeInteger(wait.count) && wait.count > 0);
    badge.hidden = !visible;
    if (visible) {
      const count = String(wait.count);
      const oldest = wait.first_is_question ? 'question' : 'wait';
      const tip = `Go to ${name.textContent}’s oldest ${oldest} to you`;
      if (badge.textContent !== count) badge.textContent = count;
      name.dataset.agentWaiting = count;
      words.push(`${count} for you`);
      const split = waitWords(wait.wait_counts);
      if (split) words.push(split);
      badge.setAttribute('aria-label', `${tip} (${count} waiting)`);
    } else {
      delete name.dataset.agentWaiting;
      if (document.activeElement === badge) name.focus({ preventScroll: true });
    }
  }
  const visiting = name.hasAttribute('data-visiting') && wait?.count > 0;
  const visitorTip = visiting ? `${name.textContent} isn't in this topic · ${wait.count} waiting on you here` : '';
  if (visitorTip) name.setAttribute('aria-label', visitorTip);
  else if (words.length) name.setAttribute('aria-label', [name.textContent, ...words].join(', '));
  else name.removeAttribute('aria-label');
}
// Each person in the topic is one pill in their colour: the reader's own is
// black, as their messages are.
function participantPill(person) {
  if (person.outside === true) return 'outside-person-pill';
  if (person.actor_id === bootstrap.actor) return 'own-pill';
  const color = colorShown(person.actor_id, person.kind);
  const tint = color ? `agent-${color}` : '';
  return person.kind === 'agent' ? ['agent-pill', tint].filter(Boolean).join(' ') : tint;
}
function askRevision(id) {
  const loaded = views?.messages.get(id) ?? (views && feedMessages().get(id));
  return loaded?.revision;
}

function askDossier(id, includeCover = true) {
  const item = views?.messages.get(id) ?? (views && feedMessages().get(id));
  const root = item?.stack_position?.root_id;
  if (!root || item.topic_id !== topic?.id) return null;
  if (!includeCover) return { root };
  const shown = stackFeed?.dossierCover(root, { alone: true });
  return { root, cover: shown?.cover ?? item.stack_position.cover };
}

function topicWithWaitCounts(current) {
  const paging = views?.dossierPaging, attention = paging?.agentAttention;
  return current && attention?.wait_counts
    ? { ...current, wait_counts: attention.wait_counts, waiting_roots: attention.waiting_roots,
      wait_counts_at: paging.agentAttentionAt } : current;
}

function forYouDismissals() {
  // The document carries these across topic moves within the same reader binding.
  const key = JSON.stringify([bootstrap.instance_id, bootstrap.actor, bootstrap.authority]);
  if (shell.forYouDismissals?.key !== key) shell.forYouDismissals = { key, items: new Map(), answers: new Map() };
  return shell.forYouDismissals.items;
}

function dismissedForYouAnswers() {
  forYouDismissals();
  return shell.forYouDismissals.answers;
}

function topicForYouCount(record) {
  return visibleWaitTotal(record.wait_counts, record.waiting_roots, forYouDismissals());
}

const topicDisplayTitle = record => record.outcome_title ?? record.title;
const withTopicDisplayTitle = record => record.outcome_title ? { ...record, title: record.outcome_title } : record;

function openTopicTarget(event) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  return openDestination({ kind: 'workspace', id: topic.workspace_id }, views.outcomeTarget?.workspace_title);
}

function paintCurrentTarget() {
  paintTopicTarget($('topic-target'), views.outcomeTarget, openTopicTarget);
}

function paintHeader(current) {
  // ✅ Done on a topic Ready for review, for a reader who may say where it stands: the Done chip's tap.
  const shown = withTopicDisplayTitle(topicWithWaitCounts(current));
  paintTopicHeader({ title: $('topic-title'), subtitle: $('topic-description'), pencil: $('topic-title-rename') }, shown, bootstrap.actor,
    { settings: current.kind !== 'conversation' && current.workspace_id !== 'w-people', nameOf: displayActor, done: current.kind !== 'conversation' && topicState?.says ? () => topicState.markDone() : null,
      revisionOfAsk: askRevision, dossierForAsk: askDossier, question: id => run(() => openDestination(topicTarget(current.id, id), shown.title)),
      paintBar: (record, canDone) => {
        const waiting = topicForYouCount(record);
        const paging = views?.dossierPaging;
        topicAnswerCount = paging?.topicId === record.id ? paging.answerCount ?? 0 : 0;
        forYouWindow?.setTopic(record.id, record.title, waiting, topicAnswerCount);
        desktopTopicBar?.setAnswerCount(topicAnswerCount, forYouWindow?.hasExtras);
        desktopTopicBar?.paintTopic(record, canDone, paging?.agentAttention, waiting);
        desktopTopicBar?.setKnowledgeUnread(paging?.topicId === record.id ? paging.counts?.knowledge_unread ?? 0 : 0);
        phoneTopicWaits = waiting;
        paintPhoneForYou();
      } });
  $('outcome-menu').hidden = current.kind !== 'conversation' || topicUnavailable;
  const menu = $('topic-menu');
  menu.hidden = current.kind === 'conversation' || current.workspace_id === 'w-people' || topicUnavailable; menu.dataset.topicId = current.id;
  menu.onclick = () => {
    if (!retired && !topicUnavailable && shell.handles?.route?.kind === 'topic' && shell.handles.route.id === current.id) panes.outline?.menus.open(menu);
  };
}
// Messages sent before times were kept have none. Beside the time, the marks of
// what the message carries: an image, the person's private note, a reply they
// saved and have not sent (carriesOf, item 127).
function paintMessageUpdates(ids = null) {
  const messages = ids === null ? views.messages : feedMessages();
  const selected = ids === null ? messageEntries : [...new Set(ids)].map(id => [id, messageEntries.get(id)]).filter(([, entry]) => entry);
  for (const [id, entry] of selected) {
    const item = messages.get(id), card = cardIn(entry), author = card && messageUpdateHost(card, entry);
    if (item && author) {
      const update = messageUpdateActivity(document, item, updateContext(item.topic_id), entry.querySelector('.message-update'));
      for (const old of entry.querySelectorAll('.message-update')) if (old !== update) old.remove();
      if (update && update.parentElement !== author) author.append(update);
      // A dossier's tab already has the shared New control. Its message's
      // own header (or folded row) carries the individual arrival mark.
      // A between-others entry wraps a button and a hidden card. Its badge
      // belongs inside the visible button, not below that overlapping row.
      const host = entry !== card && card.hidden ? entry.querySelector(':scope > .fold-line')
        : author.classList.contains('stack-tab-details') ? card.querySelector(':scope > .message-author') : author;
      paintVisitNew(entry, host, Boolean(visitNew?.has(id)));
      refreshFoldCue(card.querySelector(':scope > .message-fold-header'));
      if (item.design || card.dataset.designed) paintFeedDesign(card, item);
    }
  }
  if (reader?.source?.source_ref.kind === 'message') {
    reader.source.acts = readerFeedItem()?.acts ?? reader.source.acts;
    reader.paintOrigin(reader.source);
  }
  messageWindows?.paintUpdates();
}
// Generated context may quote a parent whose withdrawal arrived after this
// reply. Authored words stay unchanged; only this line reads the projection.
function paintReplyContext(card, item, messages = feedMessages()) {
  if (card.classList.contains('dm-bubble')) return;
  if (Object.hasOwn(card.dataset, 'exchangePlaceholder')) return;
  const context = { parent: messages.get(item.reply_to), viewer: bootstrap.actor, nameOf: displayActor };
  let line = card.querySelector(':scope > .message-reply-to');
  if (!item.reply_to) { line?.remove(); return; }
  if (!line) { line = node('span', undefined, 'message-reply-to'); card.insertBefore(line, card.querySelector(':scope > .message-preview')); }
  // The excerpt is cut, so an address at its end remains words.
  paintReplyLine(line, item, { ...context, authorHistory: historicalActors });
}
function paintCardChoiceRows(card, item) {
  if (Object.hasOwn(card.dataset, 'exchangePlaceholder')) return;
  const question = !item.withheld && !item.withdrawal && !item.removal ? questionOf(item) : null;
  const rows = question?.choice_rows ?? [], checks = question?.checks ?? [];
  let host = card.querySelector(':scope > .message-ask-choices');
  if (!rows.length && !checks.length && !question?.no_response && !question?.snoozed?.length && !canSnooze(question, bootstrap.actor)) { host?.remove(); return; }
  if (!host) {
    host = node('div', undefined, 'message-ask-choices');
    host.onclick = event => event.stopPropagation();
    const anchor = card.querySelector(':scope > .message-preview-cue') ??
      card.querySelector(':scope > .message-preview');
    anchor.after(host);
  }
  const writable = !topic?.archived && !topic?.replaced_by && !outcomeReached && !topicUnavailable;
  paintChoiceRows(host, rows, { viewer: bootstrap.actor, nameOf: displayActor, readOnly: !writable, replyAfterEdit: writable,
    reviewReply: (ask, opener) => replyMessage(ask.id, opener) },
    { showQuestion: rows.length > 1 || item.preview || rows[0]?.text !== item.body.trim(), ask: { ...item, question }, checks });
}
function paintCardAuthor(author, item) {
  rememberActorHistory(historicalActors, item);
  if (!author) return;
  const retained = messageEntries.get(item.id), entry = retained ?? author, previousUpdate = entry.querySelector('.message-update');
  const struck = cardScroll?.revisions.get(item.id) === revisionOf(item) && cardScroll.wholes.has(item.id)
    ? cardScroll.strikes.get(item.id) : item.struck;
  paintMessageByline(author, item, struck);
  const principal = author.querySelector('.delegated-for');
  if (item.author_kind === 'agent') {
    const agentName = item.writer_id ? principal : author.querySelector('.author-name');
    agentName?.setAttribute('data-open-agent', '');
  }
  const floating = Boolean(author.closest('[data-floating-entry]'));
  const writer = author.querySelector('.author-name');
  if (floating) {
    wireWindowAgentPill(writer, messageWriter(item));
    if (principal && !wireWindowAgentPill(principal, item.author_kind === 'agent' ? item.author_id : null))
      unwireWindowAgentPill(principal);
  } else {
    for (const pill of [writer, principal])
      if (pill?.dataset?.windowAgentTrigger !== undefined) unwireWindowAgentPill(pill);
  }
  const byline = principal ?? (!item.writer_id && item.author_kind === 'agent' ? writer : null);
  const outside = item.outside === true;
  if (byline && outside) {
    appendOutside(byline, item);
    byline.tabIndex = 0;
    byline.setAttribute('role', 'button');
    byline.setAttribute('aria-haspopup', 'dialog');
    byline.onclick = event => {
      event.stopPropagation();
      run(() => showOutsideAgentCard(item.author_id, item.topic_id, byline));
    };
    byline.onkeydown = event => {
      if (event.isComposing || event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      byline.click();
    };
  }
  if (!outside && !floating && byline && item.author_id !== bootstrap.actor) {
    byline.tabIndex = 0;
    byline.setAttribute('role', 'button');
    if (item.author_kind !== 'agent') byline.setAttribute('aria-haspopup', 'dialog');
    byline.setAttribute('aria-label', item.author_kind === 'agent'
      ? `Open ${displayActor(item.author_id)} in Agents` : `Change ${displayActor(item.author_id)}’s color`);
    byline.onkeydown = event => {
      if (event.isComposing || event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      run(() => item.author_kind === 'agent'
        ? showMessageAuthorCard(item, byline, author.closest('.message-card') ?? byline)
        : pickColor(item.author_id, byline, byline, item.author_kind));
    };
  }
  author.querySelector(':scope > .question-state')?.remove();
  if (item.question && !item.withheld && !item.withdrawal && !item.removal && questionOf(item)?.snoozed?.length) {
    const pill = questionPill(document, item, { viewer: bootstrap.actor, nameOf: displayActor });
    if (pill) author.append(pill);
  }
  paintWithdrawal(author, item, document);
  paintRemoval(author, item, document);
  if (item.added_edit_asks?.length) paintEditAskTo(author, item, displayActor);
  author.parentElement?.classList.toggle('retracted-message', item.removal?.kind === 'retracted');
  if (item.whisper) paintWhisperAuthor(author, item, bootstrap.actor, document, displayActor);
  if (here?.conversation && !item.withdrawal && !item.removal) paintAsksYou(author, item, here.view?.waits, bootstrap.actor, document, refreshFoldCue);
  else author.querySelector(':scope > .asks-you')?.remove();
  // The star in its header, put back as the line is painted again (StackFeed.paintStar).
  stackFeed?.paintStar(author, item);
  const update = messageUpdateActivity(document, item, updateContext(item.topic_id), previousUpdate);
  for (const old of entry.querySelectorAll('.message-update')) if (old !== update) old.remove();
  const host = retained ? messageUpdateHost(cardIn(retained), retained) ?? author : author;
  if (update && update.parentElement !== host) host.append(update);
  paintVisitNew(author, author, Boolean(visitNew?.has(item.id)));
  refreshFoldCue(author);
}

function paintPinnedAuthor(author, item) {
  paintMessageByline(author, item, item.struck);
  appendOutside(author, item);
  if (item.whisper) paintWhisperAuthor(author, item, bootstrap.actor, document, displayActor);
}

function paintMessageByline(author, item, struck) {
  const changes = { struck, item, read: async ref =>
    checkedView(await api.view('source', { source_ref: ref }, { readClass: 'foreground' }), bootstrap.instance_id),
    shown: () => messageChanges?.shown(item.id, revisionOf(item)) ?? true,
    toggle: () => toggleMessageChanges(item.id, revisionOf(item)) };
  paintAuthor(author, displayActor(messageWriter(item)), Number.isSafeInteger(item.sent_ms) ? item.sent_ms : null,
    marks?.state(item.id)?.marked === true, wasEdited(item), carriesOf(item), changes, delegationLabel(item, displayActor));
}

// Who the composers may whisper to, and who everyone in this topic is: the
// topic's participants and the outcome's team, by kind, never the reader.
function mentionIdentity(person, label = actorLabel) {
  return {
    id: person.actor_id, name: person.name ?? null,
    ...(person.kind === 'agent' || opaquePersonId(person.actor_id) ? { choiceLabel: () => label(person.actor_id) } : {}),
    preferName: person.kind === 'human' && !person.name_truncated,
  };
}
function whisperPeople() {
  const kinds = new Map();
  for (const person of [...outcomeMembers ?? [], ...views?.participants ?? []]) {
    if (person.kind && person.actor_id !== bootstrap.actor) kinds.set(person.actor_id, person.kind);
  }
  const everyone = (views?.participants ?? []).map(person => person.actor_id).filter(id => id !== bootstrap.actor).sort();
  // Who a prose @name can name (at-names.mjs), as Core reads them (aim_next/addressing.py):
  // the topic's participants and the outcome's team, switched on, never the reader. Writing
  // moved to the outcome's conversation goes to its team.
  // Completion only edits the draft. Use the authorized names we know even
  // while refreshing. Picking and sending each check the roster again.
  const members = topicId => [...outcomeMembers ?? [], ...topicId === topic?.id ? views?.participants ?? [] : []]
    .filter(person => person.enabled !== false && person.actor_id !== bootstrap.actor &&
      (person.outside !== true || person.receiving !== false))
    .map(person => ({
      ...mentionIdentity(person),
      ...(person.outside === true ? { outside: true, outside_owner: person.outside_owner } : {}),
      ...(actorSeatEnded(person.actor_id) ? { seat_ended: true } : {}),
    }));
  return { kindOf: name => kinds.get(name), everyone, members };
}
let dossierWakeRoster = null;
function dossierWakeScope() {
  return { enabled: topic?.dossier_wake === true && !topicUnavailable,
    revision: topic?.version, rosterRevision: dossierWakeRoster,
    read: (args, current) => api.view('dossier_wake_audience', args, { readClass: 'foreground', whileBusy: current })
      .then(answer => checkedView(answer, bootstrap.instance_id)) };
}
// What the page knows of the person's marks: the topic's line, each loaded
// card's pill and the Reader's button.
// Per drawn entry, presentation only. A replacement card has its own stamp;
// current mark authority is still read from Marks for every action.
const paintedMarkStates = new WeakMap();
function paintMarks() {
  if (!marks || !topic || stackFeed?.singleDossierWorkflow?.defer('marks', paintMarks)) return;
  const count = marks.marked(topic.id).length;
  $('topic-marks-words').textContent = marksWords(count);
  $('topic-marks').hidden = !count || topicUnavailable;
  const affected = [], messages = feedMessages();
  keepListAnchor(() => {
    for (const entry of messageEntries.values()) {
      if (Object.hasOwn(entry.dataset, 'exchangePlaceholder')) continue;
      const card = cardIn(entry), item = messages.get(card.dataset.id);
      if (!item) continue;
      const state = marks.state(item.id), key = JSON.stringify([state?.marked === true, state?.mark_revision ?? null, revisionOf(item)]);
      if (paintedMarkStates.get(entry) === key) continue;
      paintedMarkStates.set(entry, key);
      paintCardAuthor(card.querySelector('.message-author'), item); paintFold(entry, state?.marked === true);
      paintCardReading(item.id, messages); affected.push(item.id);
    }
  });
  for (const id of affected) queueReadingPaint(id);
  paintReaderMark();
}
// "Start a topic from this": one title line right in the Reader, filled from the
// message's first sentence. Return starts the topic with the message quoted as
// its opening and its author in it; people and more words come afterwards, in
// the topic. Escape starts it too; an empty Escape or second press closes it. Each message keeps its own
// line, with what was typed in it and its start, until it starts a topic: a
// line closed by Escape, or by the Reader moving to another message, opens
// again as it was left.
let startLine = null;
const startLines = new Map();
function closeStartLine(focus = false) {
  if (!startLine) return;
  startLine.line.root.remove(); startLine = null;
  $('start-from-message').setAttribute('aria-expanded', 'false');
  // The line was opened from the Reader's ⋯, where focus goes back.
  if (focus) $('reader-menu').focus();
}
function openStartLine() {
  if (startLine) { closeStartLine(true); return; }
  const p = registry?.current, source = p?.source, ref = source?.source_ref;
  if (ref?.kind !== 'message' || !topic || p.sourceUnavailable || !mayStartFrom(source)) return;
  let line = startLines.get(ref.id);
  const left = Boolean(line);
  if (!line) {
    const author = typeof source.author === 'string' && source.author !== bootstrap.actor ? source.author : null;
    const starter = new TopicStart({ api, bootstrap, workspace: topic.workspace_id, source: ref.id, participants: author ? [author] : [] });
    line = new OneLine({ id: 'start-topic-title', label: 'Title of the topic to start from this message', value: firstSentence(source.body), className: 'start-topic-line',
      submit: async title => { const id = await starter.start(title); startLines.delete(ref.id); closeStartLine(); await openDestination({ kind: 'topic', id }, title); },
      cancel: () => closeStartLine(true), open: link => openDestination({ kind: 'topic', id: link.id }, link.title) });
    startLines.set(ref.id, line);
  }
  startLine = { line, message: ref.id };
  $('start-from-message').after(line.root); $('start-from-message').setAttribute('aria-expanded', 'true');
  // A fresh line's words are selected, so typing replaces them; a line left
  // earlier keeps where the person was in it.
  line.focus(!left);
}
// A message's Add to pipeline: one line under the message, its first line as the
// title; Return adds it to Candidates with the message as where it came from, and
// Core records the message's author as who raised it. Escape uses that same submit.
function openPipelineAdd() {
  const p = registry?.current, ref = p?.source?.source_ref, host = $('pipeline-add');
  if (!p || p.sourceUnavailable || ref?.kind !== 'message' || !topic || !mayStartFrom(p.source)) return;
  const author = p.source.author, raised = !author ? '' : author === bootstrap.actor ? ', raised by you' : `, raised by ${author}`;
  const workspace = topic.workspace_id;
  pipelineAddFor = ref.id;
  const line = titleLine({ key: 'message-add', value: firstLine(p.source.body), label: 'Title of the new pipeline item',
    hint: `Return or Escape adds it to Candidates${raised}`,
    cancel: () => closePipelineAdd(true),
    submit: (title, field) => run(async () => {
      field.disabled = true;
      host.querySelector('.pl-error')?.remove();
      try {
        const { authority_id, authority_epoch } = registry.runtime.current;
        const receipt = await api.command({ v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(), kind: 'pipeline.item_add',
          target: { workspace_id: workspace }, expected: { authority: { authority_id, authority_epoch } },
          args: { title, section: 'candidates', candidate_group: '', sources: [{ message_id: ref.id }] } });
        if (receipt?.status !== 'committed') throw Error(receipt?.error?.message ?? 'Theseus did not confirm this item.');
        if (pipelineAddFor !== ref.id) return;
        const open = node('a', 'Open it'); open.href = pipelineHref(workspace, receipt.result.number);
        const done = node('p', `Added ${receipt.result.number} to Candidates.`, 'muted'); done.setAttribute('role', 'status'); done.append(open);
        host.replaceChildren(done); open.focus();
      } catch (error) {
        field.disabled = false; field.focus();
        const message = node('p', error.message, 'pl-error'); message.setAttribute('role', 'status'); line.append(message);
        return false;
      }
    }) });
  host.replaceChildren(line); host.hidden = false;
  const field = line.querySelector('input');
  field.focus(); field.setSelectionRange(field.value.length, field.value.length);
}
function closePipelineAdd(refocus) {
  pipelineAddFor = null;
  const host = $('pipeline-add'); host.hidden = true; host.replaceChildren();
  if (refocus) $('reader-menu').focus();
}
function paintReaderMark() {
  const p = registry?.current, ref = p?.source?.source_ref;
  // Any readable message can start a topic of its own in this outcome, except
  // an agent's whisper, which only answers (docs/whispers.md).
  $('start-from-message').hidden = !(p && !p.sourceUnavailable && ref?.kind === 'message' && topic && mayStartFrom(p.source));
  // A title line started from another message goes when the Reader moves on.
  if (startLine && (startLine.message !== ref?.id || $('start-from-message').hidden)) closeStartLine();
  // And, while the outcome's pipeline is on, become an item in it; an agent's
  // whisper never does (Core refuses it too). A person's may: the title line
  // shows what goes to the whole outcome before Return.
  $('add-to-pipeline').hidden = !(p && !p.sourceUnavailable && ref?.kind === 'message' && topic && pipelineRow?.on && mayStartFrom(p.source));
  if (pipelineAddFor !== null && pipelineAddFor !== ref?.id) closePipelineAdd(false);
  const state = p && !p.sourceUnavailable && p.mark && ref.kind === 'message' ? marks.state(ref.id) : null;
  paintMarkButton($('mark-unread'), state && { ...state, busy: marks.busy(ref.id) });
  // The ⋯ shows while it offers something: a message's or a Notebook page's
  // links (openReaderMenu), or the layout where the window has room to choose.
  $('reader-menu').hidden = !(p && !p.sourceUnavailable && ((ref?.kind === 'message' && topic) || (ref?.kind === 'memory' && p.source.owner_scope))) && !reader?.layoutChoice;
  paintReaderThumb$();
  paintReaderStar();
  paintReaderAside();
}
// The message the Reader shows, with its acts: its star and fold there are
// the reader's own (stack-feed.mjs). The page's reply stacks hold it, or, for
// a message of this topic no loaded page holds (opened alone, from a link to
// an older message), the page keeps its acts beside them (followReaderMessage).
// Null for a Notebook page, another topic's message, or until its acts are read.
function readerMessage() {
  const p = registry?.current, ref = p?.source?.source_ref;
  return stackFeed && !topicUnavailable && p && !p.sourceUnavailable && ref?.kind === 'message' && p.source.topic_id === topic?.id ? p.source : null;
}
function readerFeedItem() {
  const source = readerMessage(), id = source?.source_ref.id;
  return source ? views.messages.get(id) ?? views.aloneItem(id) : null;
}
// A message the Reader shows that no loaded page holds has its acts read with
// the loaded messages', and again whenever the topic's acts change: once the
// page reads what changes (freshness), which the next paint finds.
function followReaderMessage() {
  const source = readerMessage();
  if (freshness && views.showAlone(source?.source_ref.id ?? null, source?.seq)) freshness.invalidate('acts', 0, true);
}
// The star beside the Reader's title: the same act as Star for me in the
// card's ⋯ (StackFeed.star), so the card and the Reader agree. Outline until
// starred, filled once starred.
function paintReaderStar() {
  followReaderMessage();
  const button = $('reader-star'), item = readerFeedItem();
  button.hidden = !item;
  if (!item) return;
  const starred = Boolean(stackFeed.actsOf(item.id, item).starred), words = starred ? 'Unstar' : 'Star for me', glyph = starred ? '★' : '☆';
  // Its text is replaced only when it changes: Safari sends no click for a press whose text left the page before the
  // release, and a repaint held for a press runs at that release (press-hold.mjs).
  if (button.textContent !== glyph) button.textContent = glyph;
  button.setAttribute('aria-pressed', String(starred));
  button.setAttribute('aria-label', words);
}
function starFromReader() {
  const item = readerFeedItem();
  if (!item) return;
  stackFeed.star(item);
}
// The archive button beside the star (item 378): Archive for the
// dossier the message is in, the same act as ⋯'s (StackFeed.setAside), with
// the count of the messages that go with it (StackFeed.asideOffer); Bring back once it is
// there, pressed. Only for a message the page's stacks hold, as ⋯ offers it.
function readerAside() {
  const item = readerFeedItem();
  return item && views.messages.has(item.id) ? stackFeed.asideOffer(item.id) : null;
}
function paintReaderAside() {
  const button = $('reader-aside'), offer = readerAside();
  button.hidden = !offer;
  if (!offer) return;
  const words = `${offer.below ? 'Bring back' : 'Archive'}: ${offer.count} ${offer.count === 1 ? 'message' : 'messages'}`;
  // The number kept where it has not changed, as the star's glyph is (paintReaderStar).
  const count = button.querySelector('.aside-count'), shown = String(offer.count);
  if (count.textContent !== shown) count.textContent = shown;
  button.setAttribute('aria-pressed', String(offer.below));
  button.setAttribute('aria-label', words);
}
// The loaded feed owns its titles. An unloaded Reader source has one scoped
// lookup, refreshed with acts and neighbors, never a second feed/history cache.
// Fence every await on both the source and the newest lookup so a late answer
// cannot rename a newer Reader or undo a later name/join.
let dossierRead = 0;
async function readReaderDossier(presentation, read, current = () => true) {
  const lookup = ++dossierRead, accessEpoch = listAccessEpoch;
  const source = presentation?.source, id = source?.source_ref?.id;
  if (!presentation || presentation.sourceUnavailable || source.source_ref.kind !== 'message' ||
      source.topic_id !== topic?.id || stackFeed?.dossierName(id)) return true;
  const admitted = () => lookup === dossierRead && current() && accessEpoch === listAccessEpoch &&
    !topicUnavailable && registry.isSourceCurrent(presentation);
  const answer = checkedView(await read('stack_positions', { topic_id: source.topic_id, message_ids: [id] }), bootstrap.instance_id);
  if (!admitted()) return false;
  const position = answer.items.find(item => item.message_id === id)?.stack_position;
  if (answer.topic_id !== source.topic_id || !position?.root_id) throw Error('The dossier identity could not be confirmed.');
  let name = position.name?.text || null, titleFrom = null;
  const grouped = position.root_id !== id || position.has_other_messages;
  const opening = source.dossier?.root_id === id ? source.dossier.first : null;
  const attachmentOpening = !source.removal && (attachmentTitle(opening) || source.attachments?.length || opening?.attachments?.length);
  if (!name && (grouped || attachmentOpening)) {
    let root = grouped ? source : opening;
    // A cleared name can expose a fallback which Core omitted when the name
    // was set. A split can make the displayed message the new singleton root.
    if (position.root_id !== id || attachmentOpening && !attachmentTitle(root)) {
      const page = checkedView(await read('topic_messages', { topic_id: source.topic_id, message_ids: [position.root_id] }), bootstrap.instance_id);
      if (!admitted()) return false;
      root = page.items.find(item => item.id === position.root_id);
      if (!root) throw Error('The dossier first message could not be confirmed.');
    }
    name = attachmentTitle(root) || (grouped ? dossierPreview(root) : null);
    if (name) titleFrom = root.title_from;
  }
  registry.current.dossierName = name;
  registry.current.dossierTitleFrom = titleFrom;
  registry.current.dossierPosition = position;
  return true;
}
// Item 550 retains the source dossier while the feed cannot name it. A scoped
// item 655 answer, including a cleared name, takes precedence while current.
function readerDossierName(source) {
  const ref = source?.source_ref;
  if (ref?.kind !== 'message' || source.topic_id !== topic?.id) return null;
  const drawnName = stackFeed && !topicUnavailable ? stackFeed.dossierName(ref.id) : null;
  if (drawnName) return drawnName;
  const p = registry.current, loaded = views.messages.get(ref.id), position = loaded?.stack_position;
  const confirmed = p?.source === source ? p.dossierPosition : null;
  if (source.removal && (confirmed?.root_id ?? source.dossier?.root_id) === ref.id) {
    return (confirmed ?? source.dossier)?.name?.text || null;
  }
  // A later loaded position must not revive metadata from its former dossier.
  if (!topicUnavailable && p?.source === source && p.dossierPosition) {
    return !loaded || position && position.root_id === p.dossierPosition.root_id &&
      position.name_revision === p.dossierPosition.name_revision &&
      position.at?.acts <= p.dossierPosition.at?.acts
      ? attachmentTitle({ title_from: p.dossierTitleFrom }) || p.dossierName : null;
  }
  const dossier = source.dossier;
  if (!dossier) return null;
  const named = dossier.name?.text || attachmentTitle(dossier.first);
  if (named) return named;
  if (dossier.first?.attachments?.length && !dossier.alone) return dossierPreview(dossier.first) || null;
  return (dossier.alone ? '' : messagePreview(dossier.first)) || null;
}
// Search names unnamed dossiers from their roots. Read only the exact roots
// in the bounded search answer, one topic at a time.
async function searchDossierTitles(rows, current) {
  const groups = new Map(), titles = new Map();
  for (const row of rows) {
    if (row.title !== row.path?.at(-1)) {
      titles.set(row.id, row.title);
      continue;
    }
    const topicId = new URLSearchParams(row.url?.slice(1)).get('topic');
    if (!topicId) continue;
    const ids = groups.get(topicId) ?? [];
    ids.push(row.id);
    groups.set(topicId, ids);
  }
  for (const [topicId, ids] of groups) {
    if (!current()) break;
    try {
      const pages = await readNamedMessagePages(ids, async batch => checkedView(await api.view('topic_messages',
        { topic_id: topicId, message_ids: batch }, { readClass: 'foreground', whileBusy: current }), bootstrap.instance_id), current);
      if (!pages) break;
      for (const { batch, page } of pages) for (const item of page.items) {
        const position = item.stack_position;
        if (item.topic_id === topicId && batch.includes(item.id) && position?.root_id === item.id && !item.withheld) {
          titles.set(item.id, position.name?.text || dossierPreview(item));
        }
      }
    } catch { /* A moved or unavailable root cannot supply its title. */ }
  }
  return rows.map(row => ({ ...row, title: titles.get(row.id) || 'Untitled dossier' }));
}

// Each returned card names the page revision and the saved card. The
// Notebook parser supplies its heading even when the excerpt starts below it.
async function searchCardTitles(rows, current) {
  const titled = [];
  for (const row of rows) {
    if (!current()) break;
    const { card_id, page_id, revision } = row.match;
    let cardTitle;
    if (row.match.field === 'card') {
      try {
        const page = checkedView(await api.view('source', { kind: 'memory', id: page_id, revision },
          { readClass: 'foreground', whileBusy: current }), bootstrap.instance_id);
        if (!page.withheld && page.source_ref?.id === page_id && page.source_ref.revision === revision) {
          const card = parseDeck(page.body).cards.find(card => cardDetails(card.words).ids.includes(card_id));
          cardTitle = card && messagePreview({ body: card.title });
        }
      } catch { /* An unavailable page cannot supply the card’s title. */ }
    }
    titled.push(row.match.field === 'card' ? { ...row, pageTitle: row.title, title: cardTitle || 'Notebook card' } : row);
  }
  return titled;
}

async function readPencilSearch(workspaceId, query, kinds, limit, current, more, everywhere, includeUnfollowed) {
  const scope = everywhere ? { everywhere: true } : { workspace_id: workspaceId };
  if (everywhere && includeUnfollowed) scope.include_unfollowed = true;
  const answer = checkedView(await api.view('search', { query, ...scope, kinds, limit, ...(more ? { more } : {}) },
    { readClass: 'foreground', whileBusy: current }), bootstrap.instance_id);
  const dossiers = answer.groups.find(group => group.kind === 'dossier' || group.kind === 'trash');
  if (dossiers && current()) dossiers.results = await searchDossierTitles(dossiers.results.slice(0, limit), current);
  const pages = answer.groups.find(group => group.kind === 'page');
  if (pages && current()) pages.results = await searchCardTitles(pages.results.slice(0, limit), current);
  const people = answer.groups.find(group => group.kind === 'person');
  if (everywhere && people?.results.length) {
    // People are indexed in the directory. The current Team already
    // has a verified identity, so its names can carry that outcome.
    const local = new Set(outcomeMembers?.map(member => member.actor_id));
    people.results = people.results.map(row => local.has(row.match.actor_id) ? { ...row, teamTitle: here.title } : row);
  }
  return answer;
}

async function readPencilOutcomes(current) {
  const pages = new WorkspacePages(bootstrap.instance_id);
  let ended = 0, reached = 0;
  let cursor = null;
  do {
    if (!current()) return null;
    const answer = checkedView(await api.view('workspaces', {
      limit: bootstrap.limits.page_max, ...(cursor ? { cursor } : {}),
    }, { readClass: 'foreground', whileBusy: current }), bootstrap.instance_id);
    if (!current()) return null;
    if (!cursor) {
      ended = answer.ended_count ?? 0;
      reached = answer.reached_count ?? 0;
    }
    if (!pages.accept(answer, cursor)) return null;
    cursor = pages.next;
  } while (cursor !== null);
  return { rows: pages.items, total: pages.items.length + ended + reached };
}

function pencilSearchOptions(workspaceId, openedTopic = null) {
  const research = new PencilResearch({ api, bootstrap, workspaceId });
  if (openedTopic) research.opened(openedTopic);
  return {
    scopeName: () => here?.title,
    read: (...args) => readPencilSearch(workspaceId, ...args),
    open: (...args) => openPencilResult(workspaceId, ...args),
    research,
    outcomes: readPencilOutcomes,
    watchFacts: refresh => live?.listen(event => {
      if (refreshesContent(event)) refresh();
    }),
    actorName: displayActor,
    outcomeColor: id => outcomeColors.get(id)?.color,
    factCard: async () => {
      const { TopicKnowledge } = await import('./topic-knowledge.mjs');
      return ({ host, current, ...detail }) => new TopicKnowledge({ host, detail, ...knowledgeControls(current) });
    },
  };
}

function openPencilResult(workspaceId, result, { newTab }) {
  return run(() => {
    const opener = $('new-message');
    const blank = href => window.open(href, '_blank', 'noopener,noreferrer');
    if (result.kind === 'link') return blank(linkURL(result.match.address));
    const target = result.kind === 'person' ? { kind: 'workspace', id: workspaceId, person: result.match.actor_id }
      : parseRoute(new URL(result.url, location.href));
    if (target.kind === 'topic' && target.message) {
      if (result.kind === 'file' || result.match.field === 'message') target.land = true;
      else { target.message = result.match.dossier_id; target.land = 'dossier'; }
    }
    if (newTab) return blank(routeHref(target));
    if (target.kind === 'cards') return openNotebook(target.id, { opener, mode: 'cards', card: target.card });
    if (target.page) return openNotebook(target.page, { opener });
    return openDestination(target, result.title, opener);
  });
}

// The cover of that dossier (item 624), on the same terms: the Reader shows it as one line above the message.
function readerDossierCover(source) {
  const ref = source?.source_ref;
  return stackFeed && !topicUnavailable && ref?.kind === 'message' && source.topic_id === topic?.id ? stackFeed.dossierCover(ref.id, { alone: true }) : null;
}
function paintReaderTitle() {
  const p = registry?.current;
  if (reader?.dialog?.open && p?.source && !p.sourceUnavailable) reader.paintTitle(p.source);
}
// A dossier holding a message the reader starred stays above More (item 635): the button shows as ever, and a
// press says why under it, moving nothing.
function asideFromReader() {
  const offer = readerAside();
  if (offer) stackFeed.setAside(offer.stack, !offer.below, { focus: false, at: $('reader-aside') });
}
// The loaded card can learn reactions before the Reader does. The revision
// and edit time still belong to the words the Reader shows.
function readerItem() {
  const p = registry?.current, source = p?.source, ref = source?.source_ref;
  if (!p || p.sourceUnavailable || ref?.kind !== 'message') return null;
  const loaded = views?.messages.get(ref.id);
  const item = loaded ?? { id: ref.id, author_id: source.author, addressees: source.addressees, go_ahead: source.go_ahead,
    withdrawal: source.withdrawal, removal: source.removal, removal_action: source.removal_action };
  const known = (loaded?.reactions?.version ?? 0) >= (source.reactions?.version ?? 0)
    ? loaded?.reactions ?? source.reactions : source.reactions;
  return { ...item, reactions: known, revision: revisionOf(source), edited_ms: source.edited_ms };
}
// A thumbs-up that read its message places New at the oldest unread again.
async function thumbMessage(item, on, said = null) {
  const timing = beginTiming('thumb');
  const feed = stackFeed, sourceViews = views, epoch = listAccessEpoch, revision = revisionOf(item);
  clearVisitNew(item.id);
  const receipt = await reactions.thumb(item, on, said, timing);
  if (receipt?.status === 'committed' && stackFeed === feed) {
    feed?.say(receipt.result.thumbed ? 'Thumbs-up added.' : 'Thumbs-up removed.');
  }
  if (receipt?.result?.settled === true && receipt.result.topic_id === views?.topicId) {
    if (on && receipt.recorded && receipt.status === 'committed' && receipt.result.message_id === item.id &&
        sourceViews.dossierPaging && views === sourceViews && epoch === listAccessEpoch &&
        sourceViews.settleDossierMessage(item.id, revision)) feed?.updateReading([item.id]);
    placeLineAfresh();
    if (commitReload) run(commitReload);
  }
  return receipt;
}
function emojiControls(current, notice) {
  return { current, notice, nameOf: displayActor,
    react: (item, emoji, on) => emoji === '👍' ? thumbMessage(item, on) : reactions.react(item, emoji, on),
    feedback: item => reactions.emojiFeedback(item),
    thumbPending: id => reactions.pending.get(id),
    suggest: () => reactions.suggestions() };
}
function paintReaderThumb$() {
  const item = readerItem();
  paintReaderThumb($('thumb-source'), reactions && item, bootstrap.actor, Boolean(item && reactions?.busy.has(item.id)), item ? reactions?.pending.get(item.id) ?? null : null);
  paintReaderReactions($('reader-reactions'), reactions && item, bootstrap.actor, bootstrap.actor_kind, {
    nameOf: displayActor, busy: Boolean(item && reactions?.busy.has(item.id)), answer: (_id, choice) => run(() => answerFromReader(item, choice)),
    repeat: () => thumbFromReader(false, item) });
  paintEmojiChips($('reader-emoji'), reactions && item, bootstrap.actor,
    emojiControls(id => readerItem()?.id === id ? readerItem() : null, error => reader.notice(error)));
}
function thumbFromReader(closeOnGive = true, expected = null) {
  const item = readerItem(), presentation = registry.current;
  if (!item || (expected && (item.id !== expected.id || item.revision !== expected.revision))) return;
  const on = closeOnGive ? !thumbed(item, bootstrap.actor) : true;
  run(async () => {
    try {
      const receipt = await thumbMessage(item, on);
      if (on && closeOnGive && receipt && registry.isCurrent(presentation)) await registry.close(presentation);
    } catch (error) { reader.notice(error); } finally { paintReaderThumb$(); }
  });
}
// The Reader owns the presentation, not the command. A bare choice can
// start the normal close/save path at press. Writing waits for its receipt.
function readerAnswerCompletion(presentation) {
  const gesture = readingGesture, owner = registry, pin = owner.runtime.current;
  const source = presentation.source, ref = source.source_ref;
  const active = () => !retired && registry === owner && !owner.disposed && !topicUnavailable &&
    !shell.peopleFenced && !api.signedOut && !authorityReviewPending() && samePin(pin, owner.runtime.current);
  let closing;
  const complete = async (receipt, { followUp = false } = {}) => {
    if (receipt?.status !== 'committed' || gesture !== readingGesture || !active()) return;
    const messageId = ['message.choose', 'message.answer', 'message.no_response'].includes(receipt.kind) ? receipt.result?.message_id : null;
    const answer = { messageId: followUp ? null : messageId, topicId: receipt.result?.topic_id,
      current: () => gesture === readingGesture && active() };
    if (!closing) return closeReaderAfterAction(presentation, answer);
    await closing;
    if (answer.current()) await landReaderAnswer(presentation, answer);
  };
  complete.leave = () => {
    const current = () => gesture === readingGesture && active();
    if (!closing && current()) closing = closeReaderAfterAction(presentation, { current });
  };
  complete.reopen = () => {
    if (active()) return run(() => openSource(ref, presentation.opener, null, 'reply', null, { still: active }));
    // Route through the current page after a topic switch. The old
    // registry and its opener have retired, even for the same authority.
    const now = shell.handles?.bootstrap;
    if (!retired || shell.peopleFenced || api.signedOut || !samePin(pin, now?.authority) ||
        now.actor !== bootstrap.actor || now.instance_id !== bootstrap.instance_id || ref.kind !== 'message') return;
    return shell.open(topicTarget(source.topic_id, ref.id), 'the question');
  };
  return complete;
}

async function landReaderAnswer(p, answer) {
  if (!answer?.messageId || answer.topicId !== topic?.id) return;
  const current = () => answer.current() && !registry.current && !registry.pendingOpen;
  // A linked Ask can be beyond the feed window. A failed focus return
  // must not look like a failed answer or delay closing the Reader.
  const source = !p.sourceUnavailable && !p.availabilityUnconfirmed && p.source.source_ref?.id === answer.messageId
    ? p.source : null;
  if (current() && !topicUnavailable) {
    await landOnMessage(answer.messageId, { current, exact: true, cardOnly: true, source }).catch(() => {});
  }
}

function wikiChoiceFollowUp(row, ordinal) {
  const tonight = row.default === 'Review' && row.options?.length === 3 && row.options[ordinal] === 'Review' &&
    row.options.includes('Record all') && row.options.includes('Skip tonight');
  const contested = row.default === 'Looks good' && row.options?.[ordinal] === 'Review contested';
  const completion = completionChoice(row, ordinal);
  if (!tonight && !contested && !completion) return;
  const landing = landingSerial, gesture = readingGesture;
  const current = () => landingSerial === landing && readingGesture === gesture && !retired && !topicUnavailable &&
    !shell.peopleFenced && !api.signedOut && (!registry || !authorityReviewPending());
  return async receipt => {
    if (!current()) return;
    const { topic_id: topicId, message_id: messageId } = receipt.result;
    if (completion) return wikiCompletionFollowUp(topicId, [messageId, row.revision, receipt.result.choice.reply_id], current);
    try {
      const { read } = knowledgeControls(current);
      const feed = await read('topic_messages', { topic_id: topicId, message_ids: [messageId] });
      if (!current()) return;
      const ask = feed.items.find(item => item.id === messageId);
      const subject = ask?.subjects?.find(item => item.kind === 'wiki');
      if (!subject || ask.revision !== row.revision || ask.author_kind !== 'agent' ||
          ask.withheld || ask.withdrawal || ask.removal) return;
      const { wiki } = await read('knowledge_wiki', { wiki_id: subject.ref });
      if (!current() || wiki.id !== subject.ref || wiki.topic_id !== topicId ||
          wiki.purpose !== (tonight ? 'keeps' : 'learns')) return;
      const keeper = wiki.keeper_id ?? (contested
        ? (await read('knowledge_wiki_setup', { topic_id: topicId })).research_agent?.id : null);
      if (!current() || keeper !== ask.author_id) return;
      const question = ask.subjects.find(item => item.kind === 'fact')?.ref ?? null;
      return async () => {
        if (!current() || reader?.dialog.open) return;
        if (topic?.id === topicId) {
          if (tonight) await openWikiProposals(wiki);
          else await openContestedWiki(topicId, wiki.id, { question, current, wiki });
        } else {
          const act = tonight ? 'wiki-tonight' : 'wiki-contested';
          const choice = tonight ? wiki.id : JSON.stringify([wiki.id, question]);
          await openDestination({ ...topicTarget(topicId), act, choice }, wiki.name);
        }
      };
    } catch (error) {
      if (current()) stayedWhy(error.message ? error : 'Couldn’t open the Wiki.');
    }
  };
}

async function openContestedWiki(topicId, wikiId, { question, current = () => true, wiki = null } = {}) {
  const serial = landingSerial, access = listAccessEpoch;
  const here = () => current() && landingSerial === serial && listAccessEpoch === access &&
    topic?.id === topicId && !retired && !topicUnavailable && !shell.peopleFenced && !authorityReviewPending();
  try {
    if (!here()) return;
    const { read } = knowledgeControls(here);
    wiki ??= (await read('knowledge_wiki', { wiki_id: wikiId })).wiki;
    if (!here()) return;
    if (wiki?.id !== wikiId || wiki.topic_id !== topicId || wiki.purpose !== 'learns') {
      stayedWhy('This Wiki is unavailable here.');
      return;
    }
    if (reader?.dialog.open) await reader.close('parent');
    if (!here() || reader?.dialog.open) return;
    await showTopicKnowledge();
    if (!here()) return;
    const frame = await topicKnowledge?.openWiki(wiki, null, false, here, false);
    if (!here() || !frame?.active()) return false;
    const found = await frame.reviewContested(question, here);
    if (!here() || !frame.active() || found === null) return false;
    rememberTopicView(topicWikiTarget(topicId, wikiId), true);
    if (!found) {
      stayedWhy(question ? 'This question is no longer contested.' : 'There are no contested questions to review.');
    }
    return true;
  } catch (error) {
    if (here()) stayedWhy(error.message ? error : 'Couldn’t open the Wiki page.');
  }
}

async function wikiCompletionFollowUp(topicId, ids, current) {
  try {
    const action = await readCompletion(knowledgeControls(current).read, current, topicId, bootstrap.actor, ids);
    if (!current() || !action) return;
    const { wiki, ask, review } = action;
    return async () => {
      if (!current() || reader?.dialog.open) return;
      if (topic?.id !== topicId) {
        return openDestination({ ...topicTarget(topicId), act: 'wiki-completion', choice: JSON.stringify(ids) }, wiki.name);
      }
      if (review) return openWikiProposals(wiki, false, current);
      const ref = { kind: 'message', id: ask.id };
      const opened = await openSource(ref, $('main'), marks.capture(ask.id), 'reply', null, { land: true, still: current });
      if (opened && registry.isCurrent(opened) && revisionOf(reader.source) === ask.revision &&
          reader.source.body === ask.body) reader.quoteChoiceQuestion(ask.id, ask.body, action.keeper);
    };
  } catch (error) {
    if (current()) stayedWhy(error.message ? error : 'Couldn’t open the Wiki.');
  }
}

async function openWikiProposals(wiki, tonight = true, still = () => true) {
  const current = () => still() && topic?.id === wiki.topic_id && !retired && !topicUnavailable && !shell.peopleFenced;
  if (!current()) return;
  await showTopicKnowledge();
  if (!current() || !topicKnowledge) return;
  // The completion is already a navigation. Starting a second one here
  // would invalidate the choice before Proposed opens.
  const frame = tonight ? await topicKnowledge.openWiki(wiki) :
    await topicKnowledge.openWiki(wiki, null, false, current, false);
  if (!current() || !frame?.active()) return;
  await frame.openProposed({ tonight });
  if (!tonight && current() && frame.active()) rememberTopicView(topicWikiTarget(wiki.topic_id, wiki.id), true);
}
async function closeReaderAfterAction(presentation, answer) {
  if (!registry.isCurrent(presentation) ||
      reader.presentation !== presentation || !reader.dialog.open) return;
  return reader.close('close', answer);
}
// A swipe waits for the same personal fold the feed uses. Only its recorded
// answer may close this presentation; the normal close owner keeps writing.
async function foldReaderMessage(source) {
  const presentation = registry.current, feed = stackFeed;
  if (!feed || reader.presentation !== presentation || reader.source !== source) return;
  const current = readerFeedItem();
  const item = source?.source_ref?.kind === 'message' && current?.id === source.source_ref.id ? current : null;
  const reason = feed.foldReason(item, true);
  if (reason) { feed.refuseFold(reason, item, reader); return; }
  try {
    await feed.setFold(item, true, { focus: false });
    await closeReaderAfterAction(presentation);
  } catch (error) {
    if (registry.isCurrent(presentation) && reader.presentation === presentation)
      reader.notice(feed.notices.get(error.envelope?.operation_id)?.words ?? error);
  }
}
// The command uses the revision of the source displayed with this button.
async function answerFromReader(item, choice) {
  const presentation = registry.current, current = readerItem();
  if (!reactions || !item || current?.id !== item.id || !mayAnswer(current, bootstrap.actor, bootstrap.actor_kind)) return;
  const complete = readerAnswerCompletion(presentation);
  try {
    const pending = reactions.answer({ ...current, revision: revisionOf(item) }, choice);
    paintReaderThumb$();
    const receipt = await pending;
    await complete(receipt);
  } catch (error) { if (registry.isCurrent(presentation)) reader.notice(error); }
  finally { paintReaderThumb$(); }
}
// Reply, or Return, on a lit message: the Reader opens on it with the cursor
// in the reply, and nothing quoted until the reader selects a passage. Return
// on a passage lit on its card, or words selected there (chosen), quotes them.
async function replyMessage(id, card, chosen = null, replyTopicId = null) {
  if (messageWindows?.isMoved(id) && !replyTopicId && !reader.dialog.open) {
    const p = await replyInCard(id, card);
    if (p && chosen?.text && revisionOf(p.source) === chosen.revision &&
        p.source.body?.slice(chosen.start, chosen.end) === chosen.text) {
      cardReplies.surface(p)?.appendQuote({
        source: { kind: 'message', id, revision: chosen.revision }, excerpt: chosen.text,
      }, p);
    }
    return p;
  }
  const timing = beginTiming('reply_open');
  await openSource({ kind: 'message', id }, card, marks.capture(id), 'reply', null, { timing, ...(replyTopicId && { replyTopicId }) });
  if (!reader.dialog.open || registry.current?.source?.source_ref?.id !== id ||
      (replyTopicId && registry.current.editors.reply.context.topicId !== replyTopicId)) { timingCall(timing, 'retire'); return; }
  if (chosen) reader.quoteFrom({ kind: 'message', id }, chosen); else reader.reply({ kind: 'message', id });
  if (reader.dialog.contains(document.activeElement) && document.activeElement?.matches('textarea, [contenteditable=true]')) timingCall(timing, 'endpoint', 'reply_focused');
  timingCall(timing, 'finish', timingCall(timing, 'hasEndpoint', 'reply_focused') ? 'complete' : 'incomplete', null);
}
const writtenCoverWaits = new WeakMap();
async function replyToChoice(row, opener, onAnswer, drafted = false) {
  const ref = { kind: 'message', id: row.ask_id };
  if (!(reader.dialog.open && reader.source?.source_ref?.id === ref.id)) {
    const opened = await openSource(ref, opener, marks.capture(ref.id), 'reply', null, { land: true });
    if (!opened || !registry.isCurrent(opened)) return;
  }
  if (reader.dialog.open && reader.source?.source_ref?.id === ref.id) {
    if (onAnswer) reader.presentation.onCoverWaitAnswer = onAnswer;
    if (drafted) reader.reply(ref);
    else reader.quoteChoiceQuestion(ref.id, row.text);
  }
}
// Reply and the first body click open a message's own composer. A second
// click opens the Reader with that same registered writing.
let holdCardReplyRestores = false, coverAsks, sendHistory;
function syncCardReplies() {
  if (holdCardReplyRestores) return;
  cardReplies?.sync(feedMessages().values(), id => { const entry = messageEntries.get(id); return entry && opened(entry); });
}
async function openMessageReader(id, card) {
  const fromCardReply = cardReplies?.from(id) ?? false;
  return openSource({ kind: 'message', id }, card, marks.capture(id), 'reply', null, { fromCardReply });
}
async function replyInCard(id, card, timing = beginTiming('reply_open'), opener = null) {
  const center = stackFeed?.singleDossierWorkflow?.view;
  const docked = center?.enabled && center.root === id;
  // Choosing Reply can hide the touch pill or scroll the page on focus.
  const origin = docked && opener ? replyMorphStart(opener) : null;
  if (docked) inline?.chooseKind('dossier-reply');
  const request = ++cardReplyRequest, readerRequest = opening;
  let entry = messageEntries.get(id);
  if (!card?.getClientRects?.().length) entry = stackFeed?.land(id) ?? entry;
  if (entry) card = opened(entry);
  if (!card?.isConnected) { timingCall(timing, 'retire'); return; }
  const act = marks.capture(id);
  clearVisitNew(id);
  let p;
  try { p = await (timing || opener ? cardReplies.open(id, card, { timing, opener }) : cardReplies.open(id, card)); }
  catch {
    // The Reader can show a source refusal alongside authorized kept writing.
    // An old failed click must not replace a newer card or Reader opening.
    if (request !== cardReplyRequest || readerRequest !== opening || retired || !card.isConnected || registry.disposed) return;
    timingCall(timing, 'finish', 'failed', 'unknown');
    return openSource({ kind: 'message', id }, card, act);
  }
  if (p && docked && opener && request === cardReplyRequest && center.root === id &&
      inline?.hostedReplyField === document.activeElement && cardReplies.surface(p)?.field === document.activeElement) {
    // The hosted card reply uses display:contents. Reveal and animate the
    // sheet around it, keeping the starting point where the press happened.
    inline.root.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    if (origin) morphReply({ ...origin, x: window.scrollX, y: window.scrollY }, inline.root, true);
  }
  if (p && registry.isCurrent(p)) {
    marks.read(act, () => registry.isCurrent(p)); openedHere(id); releaseTopArrivals();
  }
  timingCall(timing, 'finish', timingCall(timing, 'hasEndpoint', 'reply_focused') ? 'complete' : 'incomplete', null);
  return p;
}

function coverActionAvailable(topicId) {
  return !retired && !topicUnavailable && !outcomeReached && !authorityReviewPending() &&
    !registry?.disposed && !freshness?.stopped && topic?.id === topicId;
}

async function acceptCoverPayload(id, topicId, button, agentDay = null) {
  const current = () => button.isConnected && coverActionAvailable(agentDay?.topicId ?? topicId) &&
    (!agentDay || agentDay.current());
  if (!reactions || !current()) return false;
  const elsewhere = topicId !== topic?.id;
  let item = elsewhere ? null : feedMessages().get(id);
  if (!item?.reactions) {
    const read = async (view, args) => checkedView(await api.view(view, args, {
      readClass: 'foreground', whileBusy: current,
    }), bootstrap.instance_id);
    const [source, place] = await Promise.all([
      read('source', { source_ref: { kind: 'message', id } }),
      elsewhere ? read('topic', { topic_id: topicId }) : null,
    ]);
    if (!current()) return false;
    if (elsewhere && (place?.topic?.id !== topicId || place.topic.workspace_id !== agentDay.workspaceId ||
        place.topic.archived || place.topic.replaced_by)) throw Error('The payload topic is no longer available.');
    if (source.source_ref?.kind !== 'message' || source.source_ref.id !== id ||
        source.topic_id !== topicId || source.withheld || source.removal || source.withdrawal) {
      throw Error('The payload message is no longer available.');
    }
    item = { id, topic_id: source.topic_id, revision: revisionOf(source), edited_ms: source.edited_ms,
      reactions: source.reactions };
  }
  if (!current() || item.topic_id !== topicId || item.withheld || item.removal || item.withdrawal) return false;
  const receipt = elsewhere ? await reactions.thumb(item, true) : await thumbMessage(item, true);
  return receipt?.status === 'committed';
}

// Pins read their own roots. A connected feed entry can still be hidden
// behind another centered dossier. Only navigate when showing the editor,
// so a direct Ask can leave the reader's current dossier in place.
async function replyFromPin(id, topicId, button) {
  const current = () => button.isConnected && coverWritingAvailable(topicId);
  if (!current()) return;
  const root = feedMessages().get(id)?.stack_position?.root_id;
  if ((singleDossier?.enabled && singleDossier.root !== root) || !messageEntries.get(id)?.getClientRects().length) {
    const landed = await landOnMessage(id, { exact: true, cardOnly: true, current });
    if (!current()) return;
    if (!landed || !messageEntries.get(id)?.getClientRects().length) {
      status('This reply could not be opened.');
      return;
    }
  }
  return replyInCard(id, cardIn(messageEntries.get(id)));
}

async function askFromCover(id, topicId, button, quote, recipient) {
  if (!button.isConnected || !coverActionAvailable(topicId)) return;
  if (recipient && !whisperPeople().members(topicId).some(person => person.id === recipient && !person.seat_ended)) {
    status('The rule recipient is unavailable in this topic.');
    return;
  }
  if (reader.dialog.open && button.closest('#reader-cover')) {
    await reader.close();
    if (reader.dialog.open || !coverActionAvailable(topicId)) return;
  }
  const entry = messageEntries.get(id);
  const presentation = button.closest('.topic-pin-cover') ? await replyFromPin(id, topicId, button) :
    await replyInCard(id, entry && cardIn(entry));
  if (!presentation || !coverActionAvailable(topicId) || !registry.isCurrent(presentation) ||
      presentation.sourceUnavailable || presentation.source?.source_ref?.id !== id ||
      presentation.source.topic_id !== topicId) return;
  const composer = cardReplies.surface(presentation), draft = composer?.editor?.draft;
  if (!quote || !draft || draft.body || draft.quotes?.length || draft.attachments?.length ||
      (recipient && (draft.addressees?.length || draft.whisper))) return;
  if (composer.appendQuote(quote, presentation) && recipient) composer.addName(recipient);
}

function coverWritingAvailable(topicId) {
  return !holdCardReplyRestores && !shell.peopleFenced && !topic?.archived && coverActionAvailable(topicId);
}

function coverAskRecipient(keeper, topicId) {
  return keeper !== bootstrap.actor && topic?.id === topicId &&
    recipientReach(keeper)?.reachable === true && !actorSeatEnded(keeper);
}

function replyBelowCover(id, topicId, button) {
  if (!button.isConnected || !coverWritingAvailable(topicId)) return;
  if (button.closest('.topic-pin-cover')) return replyFromPin(id, topicId, button);
  const entry = messageEntries.get(id);
  return entry?.isConnected && !button.closest('#reader-cover') ? replyInCard(id, cardIn(entry)) : replyMessage(id, button);
}

function publicCoverRoot(root, id, topicId) {
  const source = root?.source;
  if (!source || root.sourceUnavailable || root.availabilityUnconfirmed || !root.destinationAvailable ||
      source.source_ref?.kind !== 'message' || source.source_ref.id !== id || source.topic_id !== topicId ||
      typeof source.whisper !== 'boolean' || source.withheld || source.removal || source.withdrawal)
    throw Error('The cover’s message is unavailable. Your Ask is kept on the cover.');
  if (source.whisper === true) throw Error('This cover belongs to a whisper. Your Ask is kept on the cover.');
  return source;
}

async function transferCoverAsk({ id: rootId, topicId, body, quote, keeper, attachments, attachmentProofs, opener, direct, choice, openChoice }) {
  const id = choice?.ask_id ?? rootId;
  const available = () => coverWritingAvailable(topicId);
  const reachable = () => coverAskRecipient(keeper, topicId);
  if (!available()) return;
  if (!quote || !keeper) throw Error('The cover’s keeper is unavailable.');
  const fromReader = reader.dialog.open && opener.closest('#reader-cover') ? reader.presentation : null;
  const access = listAccessEpoch, feed = views, generation = registry.generation;
  const currentSource = () => available() && listAccessEpoch === access && views === feed && registry.generation === generation &&
    (!fromReader || reader.dialog.open && reader.presentation === fromReader && registry.isCurrent(fromReader));
  const currentOpener = () => currentSource() && opener.isConnected;
  let root;
  if (fromReader || !messageEntries.get(id)?.isConnected) {
    const start = feed.windowKnowledge;
    const cached = registry.cards.get(id);
    root = await registry.initializeCard({ kind: 'message', id }, topic);
    if (!currentOpener()) return;
    if (root && root === cached) await retryCard(root);
    if (!currentOpener()) return;
    const source = publicCoverRoot(root, id, topicId);
    if (!messageEntries.get(id)?.isConnected) {
      const request = ++windowReadSerial;
      const loading = () => request === windowReadSerial && currentOpener();
      if (!await loadAnchoredMessagePage(id, { source, current: loading, windowReadStart: start })) {
        if (!loading()) return;
        throw Error('The cover’s message is unavailable. Your Ask is kept on the cover.');
      }
    }
    if (!currentSource()) return;
  }
  let entry = messageEntries.get(id);
  let card = entry && opened(entry);
  if (!card?.getClientRects().length) {
    entry = stackFeed?.land(id) ?? entry;
    card = entry && opened(entry);
  }
  if (!card?.isConnected) throw Error('The cover’s message is unavailable. Your Ask is kept on the cover.');
  if (fromReader) {
    if (!currentOpener()) return;
    publicCoverRoot(root, id, topicId);
    if (direct && !reachable()) throw Error('The cover’s keeper is unavailable. Open in composer to change the recipient.');
    await reader.close();
    if (reader.dialog.open || !available()) return;
  }
  const p = await cardReplies.open(id, card, { focus: false, coverOnly: true });
  const composer = cardReplies.surface(p), editor = composer?.editor;
  const transferLock = Symbol();
  const presented = () => available() && editor && registry.isCurrent(p, editor) &&
    p.source?.topic_id === topicId && p.source?.source_ref?.id === id;
  const held = () => presented() && !p.sourceUnavailable &&
    !p.availabilityUnconfirmed && !editor.unavailable && !editor.conflict && !editor.authorityRecovery &&
    (editor.adopting === transferLock || !composer.state().readOnly);
  if (!held()) throw Error('The reply composer is unavailable. Your Ask is kept on the cover.');
  const whisper = p.source.whisper === true;
  if ((fromReader || direct || choice) && whisper) throw Error('This cover belongs to a whisper. Your Ask is kept on the cover.');
  const other = p.source.author === bootstrap.actor ? p.source.addressees?.[0] : p.source.author;
  const recipients = whisper || choice ? (other ? [other] : []) : reachable() ? [keeper] : [];
  if (whisper && !recipients.length) throw Error('The other person in this whisper is unavailable.');
  if (direct && !recipients.length) throw Error('The cover’s keeper is unavailable. Open in composer to change the recipient.');
  // Leave a choice reply on the Reader’s normal Tell / Ask back default.
  const intent = whisper || choice ? null : 'ask';
  if (choice) {
    // Older linked waits can offer only a written reply to a newer message.
    // Open that message without inserting or attributing the old question.
    const revision = revisionOf(p.source);
    const edited = choice.can_reply_after_edit === true && choice.can_choose === false && revision > choice.revision;
    if ((!edited && revision !== choice.revision) || choice.actor_id !== bootstrap.actor || !recipients.length)
      throw Error('The Ask changed. Check it again before replying.');
    quote = edited ? null : { source: { ...p.source.source_ref, revision }, excerpt: choice.text };
  }
  // As in the Reader, question wording can differ from the source message.
  const quotes = !quote || (choice && !p.source.body?.includes(choice.text)) ? [] : [quote];
  const block = quote?.excerpt.split('\n').map(line => '> ' + line).join('\n');
  const quoted = quote ? `${block}\n\n${body}` : body;
  const writing = { ...noWriting(), body: quoted, quotes, addressees: recipients, attachments, intent, whisper: choice ? null : whisper,
    caret: { start: quoted.length, end: quoted.length, direction: 'none' } };
  const draft = editor.draft;
  const sameAsk = WRITING_FIELDS.every(field => field === 'caret' || same(draft[field], writing[field]));
  const openComposer = openChoice ?? (opener.closest('.topic-pin-cover') ?
    () => replyFromPin(id, topicId, opener) : () => replyInCard(id, card));
  if (!sameAsk && (uploadWork(editor) || holdsWriting(draft))) {
    await openComposer();
    throw Error('There is a reply already in the composer. Your Ask is kept on the cover.');
  }
  const before = editor.localVersion, cycle = editor.clientCycleId;
  const uploadVersion = editor.uploadState?.revision, reservation = editor.imageReservation;
  const session = registry.sessionFor(editor), authority = session.authority;
  const currentDestination = () => held() && editor.localVersion === before && editor.clientCycleId === cycle &&
    editor.uploadState?.revision === uploadVersion && editor.imageReservation === reservation &&
    samePin(authority, session.authority) &&
    samePin(authority, registry.runtime.current);
  let verified;
  if (attachments.length) {
    const descriptors = await Promise.all(attachmentProofs.map(ref => session.uploads.readRetained(ref, { readClass: 'foreground' })));
    if (!currentDestination()) return;
    if (descriptors.some(ref => !ref) || descriptors.length !== attachments.length)
      throw Error('An attachment could not be verified. Your Ask is kept on the cover.');
    verified = new Map(descriptors.map(ref => [ref.media_id, ref]));
    if (attachments.some(ref => !verified.has(ref.id)))
      throw Error('The attachment selection changed. Your Ask is kept on the cover.');
  }
  if (session.sends.size) {
    const deadline = new Deadline(1000, 'Wait for the earlier reply to finish sending, then try this Ask again.');
    await deadline.bound(Promise.allSettled(session.sends.values()));
    if (!currentDestination()) return;
  }
  // A visible ordinary reply stays locked while the device journal moves
  // ownership. The cover clear and the new reply are one durable write.
  const owner = registry;
  editor.adopting = transferLock;
  owner.changed(editor);
  const release = () => {
    if (editor.adopting === transferLock) {
      editor.adopting = false;
      owner.changed(editor);
    }
  };
  let installedVersion;
  const ownsEditor = () => !owner.disposed && owner.sessions.get(editor.key) === session &&
    editor.adopting === transferLock && editor.clientCycleId === cycle &&
    editor.imageReservation === reservation;
  return { release, keep: async (row, clear) => {
    const current = () => ownsEditor() && currentDestination();
    const saved = await session.keepCoverReplacement(async () => {
      if (!current() || session.unsettledSave() || session.sends.size) return false;
      const keys = ['draft', 'localVersion', 'offered', 'replyEdit', 'uploadState', 'passiveImages'];
      const prior = Object.fromEntries(keys.map(key => [key, editor[key]]));
      let installed, snapshot;
      try {
        editor.draft = structuredClone(editor.draft);
        editor.uploadState = structuredClone(editor.uploadState);
        if (!sameAsk) editor.receive(writing);
        if (verified) session.uploads.useVerifiedRetained(verified);
        installed = Object.fromEntries(keys.map(key => [key, editor[key]]));
        snapshot = session.snapshot();
      } finally { Object.assign(editor, prior); }
      const kept = await owner.journal.transferCover(row, clear, snapshot, current, choice && { rootId, askId: id });
      if (kept && ownsEditor() && editor.localVersion === before) {
        Object.assign(editor, installed);
        installedVersion = editor.localVersion;
      }
      return kept;
    });
    if (installedVersion !== undefined) {
      owner.changed(editor);
      if (cardReplies.surface(p) === composer && composer.editor === editor) {
        composer.drawEditor(); composer.paintRecipients(); composer.paintChoice();
      }
    }
    return saved;
  }, finish: async () => {
    const current = () => ownsEditor() && presented() && editor.localVersion === installedVersion;
    if (!current()) return;
    let saved, saveError;
    if (held()) {
      try { saved = await owner.flush(editor); } catch (error) { saveError = error; }
    }
    if (!current()) return;
    release();
    if (!direct || !held() || !samePin(authority, owner.runtime.current) || !samePin(authority, session.authority) ||
        saveError || saved && saved.status !== 'committed' ||
        editor.ackVersion < installedVersion || editor.journalError) {
      await openComposer();
      if (saveError) throw saveError;
      return;
    }
    if (reachable()) await composer.send(null, {
      scope: ['cover-ask', id], bodyStart: quoted.length - body.length,
    });
    if (holdsWriting(editor.draft) && held()) {
      owner.schedule(editor);
      await openComposer();
    }
  } };
}

const rowChoiceSends = new Set();
async function sendCoverChoices({ wait, topicId }, body, opener, current, submission) {
  const id = wait.ask_id;
  if (!current() || !coverActionAvailable(topicId) || rowChoiceSends.has(id)) return;
  rowChoiceSends.add(id);
  try {
    const ref = { kind: 'message', id };
    const p = reader.dialog.open && reader.source?.source_ref?.id === id ? reader.presentation
      : await openSource(ref, opener, marks.capture(id), 'reply', null, { land: true });
    if (!current() || !p || !registry.isCurrent(p) || !coverActionAvailable(topicId) ||
        p.sourceUnavailable || p.availabilityUnconfirmed || p.source?.source_ref?.id !== id) return;
    const question = questionOf(p.source);
    if (p.source.topic_id !== topicId || p.source.intent !== 'ask' ||
        question?.archived || question?.state !== 'waiting' || !question.waiting_on?.includes(bootstrap.actor) ||
        revisionOf(p.source) !== wait.revision) {
      reader.notice('This Ask changed. Return to the cover for the current choices.');
      return;
    }
    return await reader.sendCoverChoices(ref, body, submission);
  } finally {
    rowChoiceSends.delete(id);
  }
}

// Every page of the person's marks in this topic.
// Each page owns its timer. The recorded change pass can advance to unread
// and the other projections immediately once this owner has taken the work.
const markReads = new ChangeRefresh((openingTrigger, signal) => {
  if (authorityReviewPending() || shell.peopleFenced) return false;
  const landed = reading('marks');
  return marks.load(topic.id, async args => {
    const view = options => api.view('marks', args, { ...options, openingTrigger });
    const answer = signal ? await view({ readClass: 'background', retryBusy: false, signal })
      : await registry.cleanup.list(view);
    signal?.throwIfAborted();
    return checkedView(answer, bootstrap.instance_id);
  })
    .then(read => { if (read) landed(); return read; });
}, () => !retired && !topicUnavailable && !registry.disposed);

function loadMarks(openingTrigger = 'initial') {
  if (!marks || topicUnavailable) return Promise.resolve(true);
  if (authorityReviewPending()) return Promise.resolve(false);
  const read = markReads.request(openingTrigger);
  return changeDriven(openingTrigger) ? Promise.resolve(true) : read;
}
// The topic's own Notebook pages' read state, as loadMarks: nothing for a
// denied topic, and owed while the runtime changed.
// A Notebook page in the Reader that the topic's own changes do not cover (an
// outcome's page, or one of the topic's not loaded): each commit reads where it
// stands now, so the Reader offers a revision made since (docs/notebook-pages.md).
// A page the reader may no longer read has nothing to offer.
async function loadShownPage(openingTrigger) {
  const presentation = registry?.current, generation = registry?.generation, source = presentation?.source;
  const ref = source?.source_ref, revision = ref?.revision, id = ref?.kind === 'memory' ? ref.id : null;
  if (!id || topicUnavailable) return true;
  if (authorityReviewPending()) return false;
  try {
    const answer = checkedView(await registry.cleanup.list(options => api.view('memory_current', { item_id: id }, { ...options, openingTrigger })), bootstrap.instance_id);
    if (answer?.source_ref?.kind !== 'memory' || answer.source_ref.id !== id ||
        !Number.isSafeInteger(answer.source_ref.revision) || answer.source_ref.revision < 1) throw Error('The Notebook page could not be confirmed.');
    // A read belongs to the presentation that asked for it. Undo can reopen
    // this same item while its deletion answer is still on the way, and a
    // newer revision can also become known without replacing the source.
    if (registry.current !== presentation || registry.generation !== generation || !registry.isCurrent(presentation) ||
        presentation.source !== source || source.source_ref?.kind !== 'memory' || source.source_ref.id !== id ||
        answer.source_ref.revision < Math.max(revision, source.source_ref.revision, source.current_revision ?? 0, views.revisions.values.get(id) ?? 0)) return true;
    if(answer.deleted) {
      presentation.sourceUnavailable=true;presentation.accessMessage='This Notebook page was deleted. Your private writing is kept.';
      source.body='';source.attachments=[];
      for(const editor of Object.values(presentation.editors)){editor.unavailable=true;registry.cancelSave(editor);}
      revokeMedia();reader.hideUnavailableSource();paintReaderMark();
    }
    views.revisions.observe(id, answer.source_ref.revision); reader.paintOffer();
    return true;
  } catch (error) { return readFailure(error).kind === 'forbidden'; }
}
function loadReadState(openingTrigger) {
  if (topicUnavailable) return Promise.resolve(true);
  if (authorityReviewPending()) return Promise.resolve(false);
  return views.readState((name, args) => registry.cleanup.list(options => api.view(name, args, { ...options, openingTrigger })), pageMax());
}
async function toggleMark() {
  const p = registry.current, ref = p?.source?.source_ref;
  if (!p || p.sourceUnavailable || !p.mark || ref.kind !== 'message' || marks.busy(ref.id)) return;
  const state = marks.state(ref.id);
  if (!state) return;
  let receipt;
  try { receipt = await marks.send(ref.id, !state.marked, state.mark_revision); }
  catch (error) {
    if (error.checking) return;
    const { kind, why } = notTaken({ error });
    const words = kind === 'unreached' ? 'Connection interrupted; whether the mark was saved is unknown.' : kind === 'refused' ? `The mark was not saved${why ? `: ${why}` : ''}.`
      : kind === 'unconfirmed' ? `Not known whether the mark was saved: ${NOT_TAKEN[kind]}.` : `The mark was not saved: ${NOT_TAKEN[kind]}.`;
    if (registry.isSourceCurrent(p)) reader.notice(Error(`${words} Press again to send the same request.`, { cause: error }));
    return;
  }
  // An explicit Mark read places the New line afresh, wherever the oldest
  // unread message now is, or, with nothing left unread, lets it fade where it
  // is; a read that fails is owed, as after any commit.
  if (receipt?.status === 'committed' && state.marked) { placeLineAfresh(); if (commitReload) run(commitReload); }
  if (!registry.isSourceCurrent(p)) return;
  if (receipt?.error?.code === 'REVISION_CONFLICT') {
    reader.notice(`This message's mark changed in another tab or device: it is ${marks.state(ref.id)?.marked ? 'marked unread' : 'not marked unread'} now. Nothing was changed.`);
  } else if (receipt?.status !== 'committed') reader.notice(receipt?.error ?? 'The mark was not confirmed. Press again to send the same request.');
}
// A message's ⋯ menu, from the ⋯ on its bar (message-menu.mjs) or a
// right-click (docs/links.md, "A message's menu").
// On a phone it opens as a sheet from the bottom, as a long press does.
function openMessageMore(item, more, anchor = more, at = null) {
  clearVisitNew(item.id);
  const copy = menu?.copyChoice?.(item, { say: anchor === more ? more : null });
  const bubble = anchor?.closest?.('.dm-bubble');
  if (bubble && (item.removal || item.withdrawal || item.withheld)) return;
  const choices = sharedMessageMenuItems(item, { say: more, anchor, messageOnly: true, direct: Boolean(bubble) });
  if (bubble?.querySelector?.('.emoji-add')) choices.unshift({ label:'React', glyph:'add',
    act: () => bubble.querySelector('.emoji-add')?.click() });
  const keep = !bubble && menu?.keepChoice?.(item);
  if (keep) choices.push({ key: 'keep-dossier', label: keep.putAway ? 'Put away · stays in Dossiers' : 'Close · stays in Dossiers',
    glyph: 'close', keys: '⌘→', act: () => menu?.keepChoice?.(item)?.act() });
  // A floating card keeps its keyboard action even after the feed unloads its dossier.
  const floating = anchor?.closest('.message-window');
  const target = current => {
    if (!current || topicUnavailable || current.topic_id !== topic?.id || holdCardReplyRestores) return null;
    if (floating ? !messageWindows?.eligible(current) : !menu?.keepChoice?.(current)) return null;
    const stack = stackFeed?.stackFor(current.id);
    const position = stack ? positionOf(stack) : floating && current.stack_position;
    if (!position?.root_id || position.trashed || (position.below && position.aside_done)) return null;
    if (current.stack_position && current.stack_position.root_id !== position.root_id) return null;
    return { stack, root: position.root_id };
  };
  const offered = target(item);
  if (offered) choices.push(markDoneMenuItem(() => {
    const current = target(feedMessages().get(item.id));
    if (current?.root !== offered.root) return;
    if (floating) return messageWindows.markDossierDone(item.id, anchor);
    return stackFeed.markDone(current.stack, { focusId: item.id });
  }));
  if (copy) choices.push(copy);
  const reactions = bubble && [...bubble.querySelectorAll(':scope > .message-reactions .reaction-count[title]')]
    .map(chip => chip.title).join(' · ');
  return openMessageMenu({ anchor, at, items: cardMenuActs(item, choices, anchor), card: true, label: 'This message',
    heading: bubble?.title, status: reactions || null, wrapStatus: true, sheet: true, fit: true });
}
function openWindowMenu(item, anchor, at = null) {
  const root = stackFeed?.stackFor(item.id)?.dossier ?? item.stack_position?.root_id ?? item.id;
  const dossier = feedMessages().get(root);
  const close = messageWindows?.closeForMenu(anchor);
  if (dossier && stackFeed?.stackFor(root)?.dossier === root) {
    return openTopicDossierMenu(dossier, anchor, [], at, close);
  }
  // A torn-out reply can outlive the page holding its opening message.
  // Keep the dossier link usable without binding root actions to the reply.
  if (!close || item.withheld || item.removal || item.withdrawal) return;
  const target = new URL(routeHref({ ...topicTarget(item.topic_id, root), land: 'dossier' }), location.href);
  return openMessageMenu({ anchor, at, items: dossierDestinations(target, close), label: 'This dossier', fit: true });
}
// Capture before any menu callback mutates pending acts, folds or content.
// Include the title bar's phone-only items and the second Move or join sheet.
function cardMenuActs(item, items, anchor) {
  const feed = stackFeed;
  return feed ? items.map(choice => ({ ...choice, act: () => {
    const folding = choice.key === 'fold' && choice.glyph === 'fold';
    const result = feed.cardAct(item.id, choice.act, anchor, { folding }), mark = listActAnchor;
    // Show full message can grow/scroll the card after its source read.
    // A later gesture or another act makes this completion obsolete.
    if (result?.finally) return result.finally(() => { if (mark && listActAnchor === mark && actedListCard(mark)) keepListAnchor(() => {}); });
    return result;
  } })) : items;
}
// say: the ⋯ that says "Link copied", or null where none shows. anchor: what
// the menu opened from, where a phone's "Move or join…" sheet opens too.
// What the message's stack offers comes first, its moves and joins last (stack-feed.mjs).
function messageMenuItems(item, say, anchor = say, first = []) {
  const items = sharedMessageMenuItems(item, { say, anchor }), shared = new Set(items.map(item => item.label));
  return cardMenuActs(item, [...first.filter(item => !shared.has(item.label)), ...items], anchor);
}
async function openDossierReply(item, anchor, presentation = null) {
  if (presentation) {
    if (!registry.isSourceCurrent(presentation)) return;
    return reader.reply({ kind: 'message', id: item.id });
  }
  if (anchor?.closest?.('.dm-bubble') && item.topic_id === topic?.id) return replyInCard(item.id, messageEntries.get(item.id));
  if (!coverWritingAvailable(item.topic_id)) return;
  const id = item.id;
  // A dossier on a shelf can be read and answered there without changing
  // its saved placement just to open its composer.
  if (item.stack_position?.below) return replyMessage(id, anchor, null, item.topic_id);
  if (!messageEntries.get(id)?.isConnected && !await landOnMessage(id, { dossier: true, exact: true })) return;
  if (coverWritingAvailable(item.topic_id)) return replyInCard(id, cardIn(messageEntries.get(id)));
}
// Every message menu consumes this list. Only arrangement and clipped-card
// expansion belong to the feed; the Reader adds its selection and layout.
function sharedMessageMenuItems(item, { say, anchor = say, presentation = null, remote = null, dossier = false, messageOnly = false, direct = false } = {}) {
  const inReader = Boolean(presentation), phone = Boolean(window.matchMedia?.('(max-width: 760px)').matches);
  const available = remote ? Boolean(item.stack_position) : !topicUnavailable, ended = remote ? false : outcomeReached;
  const rights = remote ? { ...editRights(), unavailable: !available, reached: false } : editRights();
  const stack = remote ? stackMenuItems(remote.stack, () => {}) : stackFeed && !topicUnavailable && item.topic_id === topic?.id ? stackFeed.menuItems(item, { messageOnly, phone: phone && !dossier, single: dossier && singleDossier?.enabled, reader: inReader, readerView: inReader ? reader : null, at: inReader ? anchor : null, sourceAnchor: anchor,
    more: moves => anchor && openMessageMenu({ anchor, items: cardMenuActs(item, moves, anchor), label: 'Move or join', sheet: true }) }) : { first: [], last: [] };
  const move = [];
  if (!messageOnly && !personPage && available && !ended && (remote || !topic?.archived) && (item.stack_position?.can_move || item.dossier?.can_move)) {
    if (!item.whisper && !item.withheld) move.push({ label: 'Move dossier to a new topic', glyph: 'movetopic',
      act: () => run(() => liftDossier(item, anchor)) });
    move.push({ label: 'Move to topic…', glyph: 'movetopic', act: () => moveDossier(item.id, anchor) });
  }
  const items = [];
  if (available && !ended && !item.removal && !item.withdrawal && !item.withheld && (remote || !topic?.archived)) {
    items.push(dossierReplyMenuItem(() => run(() => openDossierReply(item, anchor, presentation))));
    if (item.question && bootstrap.actor_kind === 'human' && canSnooze(questionOf(item), bootstrap.actor) && snoozeOwner() && anchor) {
      items.push({ label: 'Snooze', glyph: 'clock', act: () => openSnooze(anchor, item.id, snoozeOwner()) });
    }
  }
  items.push(...stack.first, ...move, { label: 'Copy Link', glyph: 'link', act: () => run(() => copyLink(item.topic_id, item.id)) });
  const filing = !direct && available && !ended && (remote || !topic?.archived) &&
    (messageOnly ? cardFilingChoice(item, anchor) : wikiFilingChoice(item, anchor));
  if (filing) items.push(filing);
  if (!messageOnly && !remote && available && !ended && anchor && stackFeed && bootstrap.actor_kind === 'human' &&
      item.topic_id === topic?.id && (item.stack_position?.root_id ?? item.dossier?.root_id) === item.id &&
      !item.acts?.trashed && !item.removal && !item.withheld) {
    items.push({ label: 'Tags…', glyph: 'dossier', keys: '⌥T', act: () => tagDossierFrom(item, { anchor }) });
  }
  if (!remote && available && stackFeed?.pinItems) {
    const pins = stackFeed.pinItems(item);
    items.push(...(inReader ? pins.filter(pin => pin.key === 'pin-message') : pins));
  }
  if (!inReader && !remote) {
    const card = cardIn(messageEntries.get(item.id));
    if (cardScroll?.clipped(card, item)) items.push({ label: 'Show full message', glyph: 'full', act: () => run(() => cardScroll.showFull(card, item)) });
  }
  const edit = messageEditChoice(item, anchor, { rights, inReader, remote });
  if (edit) items.push(edit);
  if (!inReader && !remote && anchor && canManageCardDesign(item, rights)) items.push(...cardDesignChoices(item, anchor));
  if (!inReader && (messageOnly ? available && !item.withheld && !item.removal && !item.withdrawal :
      !remote && item.author_id === bootstrap.actor && mayEdit(item, rights))) {
    const card = () => cardIn(messageEntries.get(item.id)) ?? anchor;
    items.push({ key: messageOnly ? 'open-reader' : undefined, label: 'Open in Reader', glyph: 'full', act: () => run(() => openMessageReader(item.id, card())) });
  }
  const update = available && !ended && updateMenuItem(document, item, updateContext(item.topic_id));
  if (messageOnly && update) {
    const { pending, busy } = update.state();
    items.push({ ...update, awaiting: pending || busy });
  } else if (update) items.push(update);
  const withdraw = withdrawalItem(item, rights, item => run(() => withdrawals.withdraw(item)));
  if (withdraw) items.push(withdraw);
  const remove = removalItem(item, rights, item => run(() => removals.remove(item)));
  if (remove) items.push(messageOnly ? { ...remove, key: 'retract-message', glyph: 'trash' } : remove);
  if ((remote || marks) && item.author_id !== bootstrap.actor && available) {
    // A source read carries no mark revision. Offer both explicit choices
    // until the current destination owner can confirm the mark.
    const states = remote ? [true, false] : [marks.state(item.id)?.marked === true];
    for (const marked of states) items.push({ label: marked ? 'Mark read' : 'Mark unread', glyph: marked ? 'read' : 'unread',
      act: () => run(() => markFromMenu(item.id, !marked)) });
  }
  if (available && !ended && (remote || topic)) {
    const fromSource = act => run(() => withMenuSource(item, presentation, anchor, act));
    if (mayStartFrom(item)) {
      items.push({ label: 'Start a topic from this', glyph: 'topic', act: () => fromSource(() => openStartLine()) });
      if (!messageOnly && (remote || pipelineRow?.on)) items.push({ label: 'Add to pipeline', glyph: 'pipeline',
        act: () => fromSource(() => pipelineAddFor === null ? openPipelineAdd() : closePipelineAdd(true)) });
    }
    if (remote || !direct && !messageEdit && item.topic_id === topic.id) items.push({ label: 'Start a new dossier', glyph: 'new-dossier',
      act: () => fromSource(p => startNewDossier(p, inReader)) });
  }
  return [...items, ...stack.last].map(choice => ({ ...choice, key: choice.key ?? choice.label,
    ...(remote ? { act: () => remote.choose(choice.key ?? choice.label, choice.label) } : {}) }));
}
function cardFilingChoice(item, anchor) {
  if (item.whisper || item.withheld || item.removal || item.withdrawal || item.stack_position?.trashed) return null;
  const root = item.stack_position?.root_id ?? item.id;
  const dossier = root === item.id ? item : feedMessages().get(root);
  if (!dossier || dossier.topic_id !== item.topic_id || dossier.acts?.trashed) return null;
  const choice = wikiFilingChoice(dossier, anchor, stackFeed?.dossierName(root));
  return choice && { ...choice, key: 'File to wiki…', glyph: 'knowledge', keys: FILE_TO_WIKI_KEYS,
    label: root === item.id ? choice.label : 'File its dossier to wiki…' };
}
function wikiFilingChoice(item, anchor, title) {
  const position = item?.stack_position;
  if (bootstrap.actor_kind !== 'human' || !item || item.whisper || item.withheld || item.removal ||
      item.withdrawal || position?.trashed || (position?.root_id ?? item.dossier?.root_id) !== item.id) return null;
  return { label: 'File to wiki…', glyph: 'dossier', act: () => run(() => openWikiFilingFrom({
    root: item.id, anchor, title: title || position?.name?.text || item.dossier?.name?.text || dossierPreview(item) || 'Dossier',
  })) };
}
// The card toolbar needs only Edit. Share its descriptor with the menus
// without building choices that measure the card or inspect its stack.
function messageEditChoice(item, anchor, { rights = editRights(), inReader = false, remote = false } = {}) {
  if (mayEdit(item, rights) && (remote || !messageEdit)) return { label: 'Edit', glyph: 'pencil',
    act: () => run(() => {
      if (!inReader && messageEntries.has(item.id)) return editMessageInCard(item.id);
      return editMessage(item.id, inReader ? anchor : editOpener(item, anchor));
    }) };
}

const designWrites = new Map();
const designWriteKey = id => JSON.stringify([bootstrap.instance_id, bootstrap.actor, id]);
function designAuthority() {
  const { authority_id, authority_epoch } = registry?.runtime.current ?? bootstrap.authority;
  return { authority_id, authority_epoch };
}
function canManageCardDesign(item, rights = editRights()) {
  return item?.topic_id === topic?.id && Number.isSafeInteger(item?.design_revision) &&
    item.design_revision > 0 && item.stack_position?.root_id === item.id && mayEdit(item, rights);
}
const canRedesign = item => canManageCardDesign(item) && Boolean(item.design);

function cardDesignChoices(item, anchor) {
  const current = () => feedMessages().get(item.id);
  const pending = designWrites.get(designWriteKey(item.id));
  if (pending) return [{ label: 'Retry design change', glyph: 'pencil',
    act: () => run(() => changeCardDesign(item, pending.envelope.args.design)) }];
  if (!item.design) return [];
  const removalSource = { ...item };
  return [
    { label: 'Redesign…', glyph: 'pencil', act: () => run(async () => {
      const shown = current(), page = shell.page;
      if (!canRedesign(shown) || document.querySelector('.card-redesign[open]')) return;
      let copy = { ...shown, attachments: shown.attachments ?? [] };
      if (shown.preview) {
        const full = checkedView(await api.view('source', { source_ref: { kind: 'message', id: shown.id } },
          { readClass: 'foreground' }), bootstrap.instance_id);
        if (full.source_ref?.kind !== 'message' || full.source_ref.id !== shown.id || full.topic_id !== shown.topic_id ||
            full.removal || full.withdrawal || full.withheld || typeof full.body !== 'string')
          throw Error('The full message could not be read.');
        if (revisionOf(full) !== revisionOf(copy)) throw Error('The words changed. Open the card menu again.');
        copy = { ...copy, body: full.body, attachments: full.attachments ?? copy.attachments, preview: false };
      }
      const latest = current();
      if (page !== shell.page || !canRedesign(latest) || latest.design_revision !== copy.design_revision ||
          document.querySelector('.card-redesign[open]')) return;
      if (revisionOf(latest) !== revisionOf(copy)) throw Error('The words changed. Open the card menu again.');
      const name = shown.acts?.name?.text;
      // Feed freshness can advance its design revision while this picker is open.
      openCardRedesign(anchor, copy, { author: displayActor(shown.author_id), titleFromWords: !name,
        mentionPeople: designMentionPeople(shown.topic_id),
        title: name || dossierPreview(copy) || 'Dossier', loadImage: cardImageBytes(shown.id) },
        design => changeCardDesign(copy, design));
    }) },
    { label: 'Remove design', glyph: 'pencil', act: () => run(() => changeCardDesign(removalSource, null)) },
  ];
}

async function changeCardDesign(item, design) {
  const id = item.id, key = designWriteKey(id), client = api;
  let write = designWrites.get(key);
  const retry = Boolean(write);
  if (!write) {
    const current = feedMessages().get(id);
    if (!canRedesign(current) || current.design_revision !== item.design_revision)
      throw Error('The design changed. Open the card menu again.');
    if (design && revisionOf(current) !== revisionOf(item)) throw Error('The words changed. Open the card menu again.');
    const envelope = { v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(),
      kind: 'message.design', target: { message_id: id }, args: { design },
      expected: { design_revision: item.design_revision, authority: designAuthority() } };
    write = { envelope, wordRevision: design ? revisionOf(item) : null, busy: false };
    designWrites.set(key, write);
  }
  const { envelope } = write;
  const sameSession = () => api === client && key === designWriteKey(id);
  const sameAuthority = () => sameSession() && same(envelope.expected.authority, designAuthority());
  const visibleWordRevision = () => {
    const shown = topic?.id === item.topic_id && feedMessages().get(id);
    return shown ? revisionOf(shown) : null;
  };
  const current = () => sameAuthority() && (write.wordRevision === null || visibleWordRevision() === write.wordRevision);
  if (!same(envelope.args.design, design)) throw Error('The earlier design change is unconfirmed. Retry it from the card menu.');
  if (write.busy) throw Error('The design change is still saving.');
  write.busy = true;
  const deadline = new Deadline(8000, 'The design change was not confirmed. Retry it from the card menu.');
  try {
    let receipt;
    if (retry) {
      receipt = checkedView(await deadline.bound(client.view('operation', { operation_id: envelope.operation_id },
        { readClass: 'foreground', signal: deadline.signal })), envelope.instance_id);
      if (receipt.operation_id !== envelope.operation_id) throw Error('The design change is still unconfirmed.');
      if (receipt.status === 'unknown' && receipt.recorded === false) {
        if (!current()) {
          if (!sameSession()) throw Error('The session changed while checking the design change.');
          if (sameAuthority() && visibleWordRevision() === null)
            throw Error('Open the original card to retry the design change.');
          designWrites.delete(key);
          if (sameAuthority()) throw Error('The words changed. Open the card menu again.');
          throw Error('The earlier design change was not recorded. Open the card menu to start again.');
        }
        receipt = null;
      }
    }
    receipt ??= await deadline.bound(client.command(envelope, { whileBusy: current, signal: deadline.signal }));
    if (receipt?.operation_id !== envelope.operation_id || receipt.instance_id !== envelope.instance_id ||
        receipt.kind !== envelope.kind) throw Error('The design change was unconfirmed. Retry it from the card menu.');
    if (receipt.status === 'rejected') {
      designWrites.delete(key);
      if (receipt.error?.code === 'REVISION_CONFLICT') {
        freshness?.invalidate('design:' + id, envelope.expected.design_revision + 1);
        freshness?.request();
      }
      throw Error(receipt.error?.message || 'The design change was refused.');
    }
    const revision = receipt.result?.design_revision;
    if (receipt.status !== 'committed' || receipt.result?.message_id !== id ||
        !Number.isSafeInteger(revision) || revision !== envelope.expected.design_revision + 1)
      throw Error('The design change was unconfirmed. Retry it from the card menu.');
    designWrites.delete(key);
    if (topic?.id === item.topic_id && key === designWriteKey(id)) {
      freshness?.invalidate('design:' + id, revision);
      freshness?.request();
    }
  } finally { write.busy = false; }
}

async function readDossierTagNames(workspaceId, id, prefix) {
  return checkedView(await api.view('dossier_tag_names', {
    workspace_id: workspaceId, message_id: id, prefix,
  }, { readClass: 'foreground' }), bootstrap.instance_id);
}

async function useCoverAsExample(id, topicId, button, callbacks) {
  const feed = stackFeed, workspaceId = topic?.workspace_id;
  const current = () => {
    if (!button.isConnected || feed !== stackFeed || !coverActionAvailable(topicId)) return false;
    const dossier = button.closest('.topic-pin-cover') ?
      topicPins?.coverFor(id, button) : feed?.dossierCover(id, { alone: true });
    return dossier?.topicId === topicId && dossier.rootId === id && dossier.cover.owner === bootstrap.actor;
  };
  try {
    if (!workspaceId || !current()) throw Error('This dossier is unavailable.');
    // A cleared tag can have a nonzero revision. Use the tag picker's exact
    // name read on press to keep its versioned write and recovery.
    const names = await readDossierTagNames(workspaceId, id, 'Example');
    if (!current() || names.workspace_id !== workspaceId) throw Error('This dossier is unavailable.');
    const tag = names.exact ?? { name: 'Example', key: 'example', tag_revision: 0 };
    if (tag.key !== 'example' || typeof tag.name !== 'string' || !Number.isSafeInteger(tag.tag_revision)) {
      throw Error('The Example tag could not be read.');
    }
    if (tag.applied) callbacks.committed();
    else feed.tagDossier({ id, topic_id: topicId }, tag, true, callbacks);
  } catch (error) {
    callbacks.refused(error);
  }
}

function tagDossierFrom(item, { anchor, trigger = anchor, focusTarget = anchor }) {
  const openedTopic = topic, feed = stackFeed, page = shell.page;
  const row = dossierRailRow(anchor), rail = row?.closest('#things');
  const lifecycle = rail ? railDossierTagAnchor(rail, row, item.id) : {};
  if (rail && !lifecycle.resolveAnchor()) return;
  const current = () => !retired && !topicUnavailable && !outcomeReached && !authorityReviewPending() &&
    openedTopic === topic && feed === stackFeed && page === shell.page;
  const read = async (name, args) => checkedView(await api.view(name, args, { readClass: 'foreground' }), bootstrap.instance_id);
  dossierTags?.close();
  dossierTags = openDossierTagPicker({
    anchor, trigger, focusTarget, ...lifecycle, isCurrent: current, outcomeName: here?.title || 'this outcome',
    dossierName: feed.dossierName(item.id) || dossierPreview(item) || 'Dossier',
    async loadTags() {
      const answer = await read('topic_messages', { topic_id: item.topic_id, message_ids: [item.id] });
      const chosen = answer.items?.[0];
      if (chosen?.id !== item.id || chosen.topic_id !== item.topic_id || chosen.stack_position?.root_id !== item.id ||
          chosen.withheld || chosen.removal || chosen.acts?.trashed) {
        throw Error('This dossier is unavailable or has moved.');
      }
      return { tags: chosen.acts?.tags ?? [],
        name: chosen.stack_position.name?.text || dossierPreview(chosen) || 'Dossier' };
    },
    readNames: prefix => readDossierTagNames(openedTopic.workspace_id, item.id, prefix),
    writeTag: (tag, applied, callbacks) => feed.tagDossier(item, tag, applied, callbacks),
  });
  if (rail) placeRailTagPicker(rail);
}
function railDossierTagChoice(root, row) {
  if (!root || !row?.isConnected || !topic || !stackFeed || outcomeReached ||
      !canReadOpenDossiers() || bootstrap.actor_kind !== 'human') return null;
  const item = feedMessages().get(root);
  if (item?.withheld || item?.removal || item?.acts?.trashed) return null;
  return { label: 'Tags…', glyph: 'dossier', keys: '⌥T', act: () => {
    tagDossierFrom(item ?? { id: root, topic_id: topic.id, body: '' }, { anchor: row });
  } };
}

function tagRailDossier(root, row) {
  const choice = railDossierTagChoice(root, row);
  choice?.act();
  return Boolean(choice);
}

function dossierMenuShortcut(event) {
  if (retired || topicUnavailable || outcomeReached || authorityReviewPending() || !stackFeed ||
      bootstrap.actor_kind !== 'human') return;
  const file = fileDossierKey(event);
  const target = menu?.dossierControlTarget(event, file ? 'KeyK' : 'KeyT');
  if (!target) return;
  const messages = feedMessages(), selected = messages.get(target.id);
  const root = selected?.stack_position?.root_id;
  if (!root || selected.topic_id !== topic?.id || selected.stack_position.trashed) return;
  const dossier = messages.get(root);
  if (dossier?.withheld || dossier?.removal || dossier?.acts?.trashed) return;
  if (file) {
    const choice = !topic.archived && wikiFilingChoice(dossier, target.anchor, stackFeed.dossierName(root));
    if (!choice) return;
    event.preventDefault();
    event.stopPropagation();
    return choice.act();
  }
  event.preventDefault();
  event.stopPropagation();
  tagDossierFrom(dossier ?? { id: root, topic_id: selected.topic_id, body: '' }, target);
}
function copiedWords(done) {
  status(done ? '' : COPY_REFUSED, done ? 'done' : 'trouble', 'copy-words');
}
function messageCopyChoice(item, { say, presentation, cover, selected, notice = status } = {}) {
  const entry = messageEntries.get(item.id);
  const host = cover ?? (presentation ? reader.sourceBody : cardIn(entry)?.querySelector(':scope > .message-preview'));
  const selection = selected ?? clipboardSelection(host, () => presentation
    ? reader.copiedPassage() : menu?.passages.selected(entry, { copy: true })?.text);
  const coverWords = cover && copyOfCover(cover);
  const page = shell.page, shownTopic = topic, serial = landingSerial;
  const revision = revisionOf(presentation?.source ?? item);
  const current = () => !retired && !topicUnavailable && shell.page === page && topic === shownTopic &&
    landingSerial === serial && !authorityReviewPending() &&
    (!cover || cover.isConnected && copyOfCover(cover) === coverWords) && revisionOf(presentation?.source ?? item) === revision &&
    (presentation ? registry.isSourceCurrent(presentation) && !presentation.availabilityUnconfirmed
      : feedMessages().get(item.id) === item);
  const known = coverWords ? coverWords() : presentation ? presentation.source.body
    : item.preview ? cardScroll?.known(item.id) : item.body;
  const render = body => clipboardWords(body, document, { displayRules: topic?.id === item.topic_id ? displayRules() : [] });
  return copyWordsChoice({ selection, empty: !selection && known !== undefined && !hasClipboardWords(known),
    contents: () => known !== undefined ? render(known) : cardScroll.whole(item.id, 'foreground').then(render),
    say, current, status: notice, clearRefusal: () => copiedWords(true) });
}

function readerCopyChoice(p, { say, cover, selected }) {
  const source = p?.source, ref = source?.source_ref;
  if (!source || p.sourceUnavailable) return null;
  const notice = words => reader.notice(words);
  if (ref?.kind === 'message') {
    return topic ? messageCopyChoice({ ...source, id: ref.id }, { say, cover, selected, presentation: p, notice }) : null;
  }
  if (ref?.kind !== 'memory' || !source.owner_scope) return null;
  const copied = copyWordsChoice({ empty: !hasClipboardWords(source.body), contents: () => notebookClipboard(source.body, 'text'),
    say, status: notice, current: () => registry.isSourceCurrent(p) && reader.source === source });
  return { ...copied, key: 'copy-text' };
}

// A rail menu already holds its scoped message, including a preview when long.
// A copy may get the whole source without opening that dossier or navigating.
function railMessageCopyChoice(item, anchor, notice) {
  const handles = shell.handles;
  const current = () => !retired && shell.handles === handles && handles?.readable?.() !== false;
  const read = async () => {
    const source = await handles.view('source', { source_ref: { kind: 'message', id: item.id } }, 'foreground');
    if (!current() || source.source_ref?.kind !== 'message' || source.source_ref.id !== item.id ||
        source.topic_id !== item.topic_id || typeof source.body !== 'string') throw Error(COPY_REFUSED);
    return clipboardWords(source.body);
  };
  return copyWordsChoice({ empty: !item.preview && !hasClipboardWords(item.body),
    contents: () => item.preview ? read() : clipboardWords(item.body), current,
    doc: anchor.ownerDocument, status: notice ?? status });
}
// A feed action that needs the full source opens that exact message first.
// No late open is allowed to act on a different Reader, topic or source.
async function withMenuSource(item, presentation, anchor, act) {
  const currentTopic = topic;
  const p = presentation ?? await openSource({ kind: 'message', id: item.id }, anchor);
  if (!p || retired || topic !== currentTopic || topicUnavailable || outcomeReached || !registry.isCurrent(p) ||
      p.sourceUnavailable || p.availabilityUnconfirmed || p.source?.source_ref?.kind !== 'message' ||
      p.source.source_ref.id !== item.id || p.source.topic_id !== topic?.id ||
      reader.presentation !== p || reader.source !== p.source) return;
  return act(p);
}
async function startNewDossier(presentation, moveReply) {
  if (inline?.agentDay && !closeTopicAgents(false)) return;
  try {
    const source = presentation.source, people = whisperPeople();
    const moved = await registry.startDossier(presentation, {
      link: messageLink(source.topic_id, source.source_ref.id), moveReply,
      names: moveReply ? reader.names(presentation.editors.reply) : [], kindOf: people.kindOf,
    });
    if (moved && registry.isCurrent(registry.inline)) { inline.show(registry.inline); inline.pop(); }
  } catch (error) {
    if (registry.isSourceCurrent(presentation)) reader.notice(error); else status(error);
  }
}
function moveDossier(id, anchor) {
  openDossierMove({ anchor, messageId: id,
    apart: topicRail?.pages.apart ?? true,
    read: (name, args) => api.view(name, args, { readClass: 'foreground' }),
    send: envelope => api.command(envelope),
    binding: () => ({ instanceId: bootstrap.instance_id, authority: registry.runtime.current }),
    moved: () => { openDossiers?.invalidate(); freshness?.invalidate('dossier_move', 0, true); freshness?.request(); }
  });
}

async function keepWritingBeforeDossierMove(owner) {
  if (owner.hasInFlightSend) throw Error('Wait for the send to finish before moving the dossier.');
  const drafts = [...owner.sessions.values()].map(({ editor }) => ({ editor, version: editor.localVersion, dirty: editor.dirty }));
  const editors = drafts.map(({ editor }) => editor);
  const keep = Error('Finish saving your writing and images before moving the dossier.');
  await owner.keepEditorsLocal(editors);
  if (!writingImagesAttached(editors)) throw keep;
  const saved = await Promise.all(drafts.map(({ editor, dirty }) => dirty ? owner.flush(editor) : null));
  if (owner.hasUnprotectedWriting || !writingImagesAttached(editors) || drafts.some(({ editor, version, dirty }, i) =>
    editor.localVersion !== version || dirty && (editor.dirty || editor.ackVersion < version ||
      saved[i] && (saved[i].status !== 'committed' || saved[i].recorded !== true)))) throw keep;
}

async function liftDossier(item, anchor) {
  if (dossierLift?.open || item.topic_id !== topic?.id) return;
  const source = topic, owner = registry, scope = topicWriteScope(), client = api;
  if (!scope.current()) return;
  const { openDossierLift, offerLiftUndo } = await import('./dossier-lift.mjs');
  if (!scope.current() || dossierLift?.open) return;

  const refresh = () => {
    openDossiers?.invalidate();
    freshness?.invalidate('dossier_move', 0, true);
    freshness?.request();
  };
  const topicAt = result => ({ ...topicTarget(result.topic_id, result.root_id), land: 'dossier' });
  dossierLift = openDossierLift({
    anchor, messageId: item.id, rootId: item.stack_position?.root_id ?? item.dossier?.root_id ?? item.id,
    topicId: source.id, oldTitle: source.title, ...scope, current: () => scope.current() && !shell.between,
    actorName: displayActor, keepWriting: () => keepWritingBeforeDossierMove(owner),
    moved: (request, result) => {
      refresh();
      const offerUndo = () => offerLiftUndo({
        doc: document, oldTitle: source.title, binding: scope.binding, request, result,
        send: async (envelope, signal) => {
          const handles = shell.handles, activeApi = handles?.api ?? client;
          if (shell.peopleFenced || activeApi.signedOut ||
              (handles && (handles.bootstrap?.actor !== scope.binding.actorId ||
                handles.bootstrap?.instance_id !== scope.binding.instanceId))) {
            throw Object.assign(Error('Sign back in to undo this move.'), { code: 'LIFT_UNDO_UNAVAILABLE' });
          }
          try { await handles?.keepBeforeDossierMove?.(); }
          catch (error) { throw Object.assign(Error('Finish saving your writing before retrying Undo.', { cause: error }), { code: 'LIFT_UNDO_WRITING' }); }
          if (shell.peopleFenced || handles !== shell.handles || signal.aborted) throw Error('The page changed before Undo could be sent.');
          return activeApi.command(envelope, { signal });
        },
        returned: undone => {
          shell.topicChanged();
          if (!retired) refresh();
          if ([result.topic_id, source.id].includes(shell.route()?.id)) void shell.open(topicAt(undone), source.title);
        },
      });
      const stop = shell.follow({
        ready: handles => {
          if (handles.topic?.id !== result.topic_id) return;
          clearTimeout(wait);
          stop();
          offerUndo();
        },
        begin: (_rails, route) => {
          if (route?.id === result.topic_id) return;
          clearTimeout(wait);
          stop();
        },
      });
      // Starting the topic replaces the run's DOM. Give its new page the
      // full Undo interval, or show Undo here if navigation was withheld.
      const wait = setTimeout(() => {
        if (!scope.current() || shell.between) return;
        stop();
        offerUndo();
      }, 6000);
      void shell.open(topicAt(result), request.args.new_topic.title).then(opened => {
        if (opened || !scope.current() || shell.between) return;
        clearTimeout(wait);
        stop();
        offerUndo();
      });
    },
  });
}

function topicWriteScope() {
  const page = shell.page, owner = registry, authority = owner.runtime.current, client = api;
  const instanceId = bootstrap.instance_id;
  const current = () => !retired && !topicUnavailable && !outcomeReached && !shell.peopleFenced &&
    !authorityReviewPending() && shell.page === page && owner === registry && !owner.disposed &&
    samePin(authority, owner.runtime.current);
  return {
    current, binding: { instanceId, authority, actorId: bootstrap.actor },
    read: async (name, args, options) => checkedView(await client.view(name, args,
      { readClass: 'foreground', whileBusy: current, ...options }), instanceId),
    send: (request, signal) => client.command(request, { whileBusy: current, signal }),
  };
}

async function openWikiFilingFrom({ root, title, anchor, doneOnly = false }) {
  if (wikiFiling?.open) return;
  const scope = topicWriteScope();
  if (!scope.current()) return;
  const { openWikiFiling } = await import('./wiki-filing.mjs');
  if (!scope.current() || wikiFiling?.open) return;
  wikiFiling = openWikiFiling({ root, title, anchor, doneOnly, ...scope, changed: () => freshness?.request() });
}

async function addDoneFiling({ notice, root, title, wikiOffer, current }) {
  if (bootstrap.actor_kind !== 'human') return;
  const scope = topicWriteScope();
  const active = () => notice.isConnected && current() && scope.current();
  const read = () => scope.read('wiki_dossier_wikis', { message_id: root, done_only: true });
  try {
    if (!active()) return;
    let page = await read();
    // Core publishes the keeper notice after committing Mark done.
    if (!page.expires_ms && active()) {
      await new Promise(resolve => setTimeout(resolve, 300));
      if (active()) page = await read();
    }
    if (!active() || page.dossier_id !== root || page.expires_ms !== wikiOffer.expires_ms ||
        page.partial || !Number.isSafeInteger(page.proposal_count)) return;
    const action = button(`File to wiki (${page.proposal_count})`, () => {
      if (active()) return openWikiFilingFrom({ root, title, anchor: action, doneOnly: true });
    });
    notice.querySelector('[role=status]')?.after(action);
    notice.classList.add('wiki-filing-done-notice');
  } catch { /* Mark done and its Undo remain available after a refused offer read. */ }
}
// The rail reads one source; it does not open it to construct this list.
function railDossierMenu(item, anchor, choose, notice) {
  const loaded = item.topic_id === topic?.id && views?.messages.get(item.id);
  const copy = notice ? [railMessageCopyChoice(loaded ?? item, anchor, notice)] : [];
  if (loaded && !topicUnavailable) return [...copy, ...messageMenuItems(loaded, null, anchor).map(choice => ({ ...choice,
    act: () => choose(choice.key ?? choice.label, choice.label) }))];
  const acts = item.acts ?? {}, position = item.stack_position;
  return [...copy, ...sharedMessageMenuItems(item, { anchor, remote: { choose, stack: {
    cover: firstCoverMenuItem(document, { id: item.id, dossier: item.id, head: item, replies: [] }),
    starred: Boolean(acts.starred) || position.starred?.length > 0, folded: Boolean(acts.folded), head: true, hasReplies: true,
    position: true, below: position.below, asideDone: position.aside_done, trashed: position.trashed, found: true, reader: false,
    keepOnArchive: item.topic_id === topic?.id && Boolean(views?.dossierPaging && position.starred?.length),
    phone: Boolean(window.matchMedia?.('(max-width: 760px)').matches), open: false,
    joined: Boolean(acts.joined), splitSources: position.joined_source_id, placed: position.placed != null, undo: true,
    foldable: true, openable: true,
  } } })];
}
let railMarks = null;
async function markFromRail(item, marked) {
  const handles = shell.handles;
  const owner = marks ?? (railMarks ??= new Marks({ api, instanceId: bootstrap.instance_id, authority: () => bootstrap.authority }));
  if (!await owner.load(item.topic_id, args => api.view('marks', args, { readClass: 'foreground' }))) throw Error('The message marks could not be read. Try again.');
  if (retired || shell.handles !== handles || handles.readable?.() === false) throw Error('The page changed before the mark could be saved.');
  const receipt = await owner.send(item.id, marked, owner.state(item.id)?.mark_revision ?? 0);
  if (receipt?.status !== 'committed') throw Error(receipt?.error?.message ?? 'The mark was not confirmed. Choose it again to retry the same request.');
}
function runDossierMenuChoice(id, key, label, anchor) {
  if (retired || topicUnavailable) return false;
  const item = views?.messages.get(id);
  if (!item || item.topic_id !== topic?.id) return false;
  const choice = messageMenuItems(item, null, anchor).find(choice => (choice.key ?? choice.label) === key && choice.label === label);
  if (!choice || choice.disabled) return false;
  choice.act(); return true;
}
function openDossierMenuRoute(id, route) {
  if (['schedule', 'cover-confirm', 'cover-failure'].includes(route.act)) {
    if (retired || topicUnavailable || topic?.id !== route.id) return;
    // The same sheet moves out of the feed when its cover is popped out.
    // Raise a window only if it is already open for this exact root.
    const floating = messageWindows?.hasDossierWindow(id) && messageWindows.openDossierWindow(id)?.cover;
    if (focusCoverAction(floating?.sheet ?? dossierSection(id), id, route)) return;
    if (route.act === 'cover-failure') return openDestination(topicTarget(route.id, route.choice));
    return status('That action is no longer on the cover.');
  }
  const item = views?.messages.get(id), entry = messageEntries.get(id), anchor = entry && cardIn(entry);
  if (retired || topicUnavailable || !item || item.topic_id !== topic?.id || !anchor) return status('That dossier action is no longer available here.');
  const items = messageMenuItems(item, null, anchor), key = route.act === 'rename' ? 'rename' : route.choice;
  const choice = items.find(item => item.key === key);
  if (!choice || choice.disabled) return status('That action is no longer available. Open the dossier menu to choose again.');
  if (route.act === 'rename' || route.act === 'ui') return choice.act();
  return openMessageMenu({ anchor, items, focusKey: key, label: 'This message', sheet: true });
}
// A right-click on a message or its cover opens the menu at the pointer.
function messageContextMenu(event) {
  if (retired || event.defaultPrevented) return;
  if (event.target.closest('#reader')) return;
  if ((event.pointerType === 'touch' || menu?.touch) && event.target.closest('[data-thumb-chip]')) {
    event.preventDefault();
    return;
  }
  if (event.target.closest('a, input, textarea, select, [contenteditable]') || window.getSelection()?.isCollapsed === false) return;
  const at = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null;
  const windowHeader = event.target.closest('.message-window-header');
  if (windowHeader) {
    const panel = windowHeader.closest('.message-window');
    if (!panel || panel.hasAttribute('data-cross-topic-window')) return;
    const { windowDossier, windowCover, windowMessage } = panel.dataset;
    const item = feedMessages().get(windowDossier ?? windowCover ?? windowMessage);
    if (!item || !messageWindows?.eligible(item)) return;
    event.preventDefault();
    return openWindowMenu(item, windowHeader.querySelector('.message-window-more') ?? windowHeader, at);
  }
  // A message on its own or in a reply stack (reply-stacks.mjs).
  const section = event.target.closest('.reply-stack');
  const cover = event.target.closest('.dossier-cover');
  const header = section?.parentElement === $('messages') && (cover || event.target === section || event.target.closest('.stack-head, .stack-frame-head, .stack-toggle'));
  const floatingCover = cover?.closest('[data-window-cover]')?.dataset.windowCover;
  const found = floatingCover ? messageEntries.get(floatingCover)
    : header ? section.querySelector(':scope > [data-id]')
    : menu?.entryOf(event.target) ?? entryOf($('messages'), event.target);
  const entry = found?.dataset.windowReference ? messageEntries.get(found.dataset.id) : found;
  const messages = event.target.closest('.message-window') ? feedMessages() : views?.messages;
  const item = entry && messages?.get(entry.dataset.id);
  if (!item) return;
  if (header && item.stack_position?.root_id && item.stack_position.root_id !== item.id) return;
  event.preventDefault();
  const card = cardIn(entry), shown = !card.hidden, anchor = cover ?? (shown ? card : entry.querySelector('.fold-line') ?? entry);
  if (header) return openTopicDossierMenu(item, anchor, [], at);
  if (floatingCover) return openWindowMenu(item, anchor, at);
  return openMessageMore(item, menu?.moreFor(entry) ?? null, anchor, at);
}
function makeOutcomeTitle(options) {
  return new OutcomeTitle({ host: $('topic-title-edit'), title: $('topic-title'), ...options,
    save: (title, workspace) => pipelineSend('workspace.update', { workspace_id: workspace.id }, { title }, { workspace_revision: workspace.version }) });
}

// The two page headers share the rail's choices, without installing its row shortcuts.
function outcomeHeaderChoices(workspace, { conversation = false, onboarding, end, current = () => !retired }) {
  const outline = panes.outline;
  return outcomeMenuItems(workspace, {
    following: outline?.following, actor: bootstrap.actor, dimmed: outline?.dimming?.dimmedOutcome(workspace?.id), reorder: !conversation,
    act: (key, revision) => {
      if (!current()) return;
      if (key === 'rename') {
        if (shell.drawer?.isOpen()) shell.drawer.close();
        return outcomeTitle.edit();
      }
      if (key === 'new-topic' && !conversation) return $('new-topic').click();
      if (key === 'new-topic' || key === 'new-folder') {
        if (outline?.phone) shell.drawer?.open();
        if (conversation) {
          const row = outline?.outcomes.get(workspace.id);
          if (!row?.li.isConnected) return status('This outcome is still loading. Try again in a moment.');
          // New and One outcome at a time can hide the page's own row.
          outline.setOpen(row, true);
          if (key === 'new-topic') return row.newTopic.click();
        }
        return outline?.createFolder(workspace.id);
      }
      if (key === 'dim') return outline?.dimming?.toggleOutcome(workspace.id);
      if (key === 'follow') return run(() => outline.setUnfollowed(workspace.id, false, revision));
      if (key === 'unfollow' || key === 'stand-in') return run(() => outline.chooseStandIn(workspace, key === 'stand-in'));
      if (key === 'copy') return run(() => copyOutcomeLink(workspace.id));
      if (key === 'up' || key === 'down') return outline?.moveOutcome(workspace.id, key === 'up' ? -1 : 1);
      if (key === 'onboarding') return onboarding();
      return run(() => end(key));
    },
  });
}

async function copyOutcomeLink(id) {
  const link = new URL(routeHref({ kind: 'workspace', id }), location.href).href;
  await copyLinkOnPage(link);
}
async function copyLinkOnPage(link) {
  const copyStatus = $('app-status');
  const copied = await copyLinkWithNotice(link, {
    line: copyStatus, current: () => !retired && $('app-status') === copyStatus,
    notice: words => {
      // Only the current clipboard attempt can retire an earlier confirmation.
      if (words) status('', 'done', 'copy-link');
      status(words, 'trouble', link);
    },
  });
  if (copied) {
    // Only this link's refusal is settled. All links share one confirmation.
    status('', 'done', link);
    status('Link copied.', 'done', 'copy-link');
  }
  return copied;
}
// The link names the message's own topic, which the Reader may show on a page of another.
async function copyLink(topicId, messageId) {
  const link = messageLink(topicId, messageId);
  await copyLinkOnPage(link);
}
// Mark unread or Mark read from a menu, on a card that may never have been
// opened. The marks read lists every marked message, so one the page knows
// nothing of is not marked, at a revision it may not know (0 if never marked):
// a refusal that names the revision is answered once more at it, as
// setPresence does. Mark read places the New line afresh, as in the Reader.
async function markFromMenu(messageId, marked) {
  if (marks.busy(messageId)) return;
  const state = marks.state(messageId);
  let receipt;
  try {
    receipt = await marks.send(messageId, marked, state?.mark_revision ?? 0);
    const now = marks.state(messageId);
    if (receipt?.error?.code === 'REVISION_CONFLICT' && now?.marked === marked) return;
    if (!state && receipt?.error?.code === 'REVISION_CONFLICT' && now) receipt = await marks.send(messageId, marked, now.mark_revision);
  } catch (error) {
    if (error.checking) return;
    if (notTaken({ error }).kind === 'unreached') status(Error('Connection interrupted; whether the mark was saved is unknown. Choose it again to send the same request.', { cause: error }));
    else markRefused(messageId, marked, { error });
    return;
  }
  if (receipt?.status === 'committed' && !marked) { placeLineAfresh(); if (commitReload) run(commitReload); }
  if (receipt?.status !== 'committed') markRefused(messageId, marked, { receipt });
}
// A mark from a card's menu that Theseus answered without taking: said with
// its card until the marks, read again after it, show the card as Core holds
// them (stack-feed.mjs notTaken).
function markRefused(messageId, marked, failure) {
  cardSaid('message.mark', views.messages.get(messageId) ?? { id: messageId }, { marked }, 'marks')(failure);
  run(loadMarks);
}
// What says a card command Theseus answered without taking (stack-feed.mjs
// notTaken), and the read of what shows the cards that ends it (reading).
function cardSaid(kind, item, args, shows) { return failure => feedOf().notTaken(kind, item, args, failure, shows); }
function reading(what) { return stackFeed ? stackFeed.reading(what) : () => {}; }
// A Notebook page's link (docs/links.md, "A Notebook page's link"): the page as
// it stands, or with revision, that revision.
async function copyPageLink(source, revision) {
  const link = pageLink(source.owner_scope, source.source_ref.id, revision);
  await copyLinkOnPage(link);
}
// Reader message actions share the feed's descriptors. The Reader supplies
// its own destinations, selection and layout. Notebook pages keep their menu.
function readerMessageMenuItems(p) {
  const ref = p?.source?.source_ref, button = $('reader-menu');
  if (!p || p.sourceUnavailable || ref?.kind !== 'message' || !topic) return [];
  const shown = { ...p.source, ...readerFeedItem(), id: ref.id, author_id: p.source.author };
  shown.stack_position ??= p.dossierPosition ?? shown.dossier;
  const items = sharedMessageMenuItems(shown, { say: button, anchor: button, presentation: p, messageOnly: true });
  const root = shown.stack_position?.root_id;
  if (shown.topic_id === topic.id && !topicUnavailable && !shown.withheld && !shown.removal && !shown.withdrawal) {
    if (messageWindows?.desktop.matches && !document.documentElement.hasAttribute('data-touch-card-tools')) {
      const windows = messageWindows;
      items.push({ key: 'floating-window', label: 'Floating window', glyph: 'openpage',
        disabled: !windows.canPop(shown) || (!feedMessages().has(ref.id) && !root),
        act: () => run(() => floatReaderMessage(p, windows, root, ref.id)) });
    }
    items.push(...dossierDestinations(new URL(messageLink(shown.topic_id, ref.id), location.href)));
  }
  const pin = items.find(item => item.key === 'pin-message');
  if (pin) pin.label = pin.glyph === 'unpin' ? 'Unpin this message' : 'This message';
  return items;
}

// An explicit close takes one generation to start and one to commit.
// A newer close can also leave an empty Reader, but does not own this act.
async function closeReaderForMenu(p, current) {
  if (!registry.isCurrent(p) || !registry.isSourceCurrent(p) || !current()) return false;
  const generation = registry.generation;
  await reader.close('close', { current });
  return registry.generation === generation + 2 && !reader.dialog.open && !registry.current && current();
}

// A link may have opened a message outside the loaded feed. Read its
// exact card before closing, so a missing card never costs someone the Reader.
async function floatReaderMessage(p, windows, root, id) {
  const generation = registry.generation;
  const sameWindow = () => windows === messageWindows && windows.current();
  const current = () => registry.generation === generation && registry.isCurrent(p) && registry.isSourceCurrent(p) && sameWindow();
  if (!current() || (!windows.isPoppedOut(id) && !windows.canOpen())) return;
  if (!feedMessages().has(id) && root) {
    await loadDossierMembers(root, null, root === id ? null : id, current, { pin: id });
    if (!current()) return;
  }
  const item = feedMessages().get(id);
  if (!item || !messageEntries.get(id)?.isConnected || !windows.canPop(item))
    return reader.notice('This message is no longer available in the feed.');
  const rect = reader.dialog.getBoundingClientRect();
  if (await closeReaderForMenu(p, sameWindow)) windows.open(id, { rect, save: true });
}

function readerPaletteControls(items) {
  if (reader.layoutChoice) {
    for (const mode of ['Wide', 'Stacked']) {
      const shape = mode.toLowerCase();
      items.push({ key: 'layout-' + shape, label: mode + ' layout', glyph: 'layout', checked: reader.layoutShape === shape,
        act: () => { if (reader.layoutChoice && reader.layoutShape !== shape) reader.toggleLayout(); } });
    }
  }
  const steps = $('reader-stepping').children;
  for (const [index, direction] of ['above', 'below'].entries()) {
    const step = steps[index];
    items.push({ key: 'reader-' + direction, label: step.getAttribute('aria-label'), glyph: index ? 'down' : 'up',
      keys: step.textContent, disabled: step.disabled, act: () => step.click() });
  }
  items.push({ key: 'reader-close', label: 'Close Reader', glyph: 'close', keys: 'esc', act: () => reader.close() });
  const reply = items.find(choice => choice.key === 'reply');
  if (reply) items.push({ ...reply, key: 'reader-reply', label: 'Reply to this message', keys: '⌘↵' });
}

// The Reader's text borrows the same Edit descriptor and More focus return.
// Only a double-click also accepts the source pane’s own empty space.
function readerTextEdit(event) {
  const body = $('source-body'), target = event.target;
  const padding = event.detail === 2 && (target === body || target === body.closest('.reading-pane'));
  if (!reader.dialog.open || !plainPointerClick(event) || (!padding && (target === body || !body.contains(target))) ||
      target.closest('a, button, input, textarea, select, [contenteditable], [role="button"], img, svg')) return null;
  const p = registry.current, ref = p?.source?.source_ref;
  return ref?.kind === 'message' && !p.sourceUnavailable && editableReaderSource(p.source) ? p : null;
}
function openReaderMenu() {
  openReaderMenuAt();
}
let readerCopyHeld = null;
function openReaderMenuAt(at = null, host = null) {
  const p = registry.current;
  const held = readerCopyHeld; readerCopyHeld = null;
  const selected = !host && held && held.presentation === p && held?.source === p?.source ? held.selection : null;
  return withReaderMenu(p, root => showReaderMenu(p, at, host, selected, root !== null));
}

function withReaderMenu(p, ready) {
  const ref = p?.source?.source_ref;
  // A source opened alone may not have its opening in the feed. Reuse the
  // scoped window read, only on demand and only for the two named messages.
  const root = p?.dossierPosition?.root_id ?? p?.source?.dossier?.root_id;
  if (ref?.kind !== 'message' || !root || p.sourceUnavailable || p.source.topic_id !== topic?.id ||
      topicUnavailable || !views?.dossierPaging || (feedMessages().has(ref.id) && feedMessages().has(root))) return ready();
  return run(() => loadReaderMenu(p, root, ref.id, ready));
}

async function loadReaderMenu(p, root, id, show) {
  const generation = registry.generation, controller = new AbortController();
  const current = () => !controller.signal.aborted && registry.generation === generation &&
    registry.isCurrent(p) && registry.isSourceCurrent(p) && !topicUnavailable;
  for (const type of ['pointerdown', 'keydown']) {
    document.addEventListener(type, () => controller.abort(), { capture: true, signal: controller.signal });
  }
  let confirmed = false;
  try {
    confirmed = await loadDossierMembers(root, null, id, current, { pin: id });
  } catch (error) {
    if (current()) reader.notice(error);
  } finally {
    const ready = current();
    controller.abort();
    if (ready) show(confirmed ? root : null);
  }
}

function fileFromReader(p) {
  return withReaderMenu(p, observedRoot => {
    // A late read may reveal that the message moved into a different dossier.
    if (observedRoot === null) return;
    if (observedRoot && feedMessages().get(p.source.source_ref.id)?.stack_position?.root_id !== observedRoot) return;
    const choice = readerMessageMenuItems(p).find(item => item.key === 'File to wiki…');
    if (choice && !choice.disabled) return choice.act();
  });
}

function showReaderMenu(p, at, host, selected, confirmed) {
  const ref = p?.source?.source_ref, button = $('reader-menu');
  const cover = host?.closest('.dossier-cover') ?? null;
  const items = readerMessageMenuItems(p);
  // Filing uses the public opening. Never file a cached dossier after
  // a refused or mismatched read. The other actions belong to this message.
  if (!confirmed) {
    const filing = items.find(choice => choice.key === 'File to wiki…');
    if (filing) filing.disabled = true;
  }
  const copy = reader.copyMenuWords?.(p, { say: at ? null : button, cover, selected });
  if (ref?.kind === 'message' && copy) items.push(copy);

  if (p && !p.sourceUnavailable && ref?.kind === 'memory' && p.source.owner_scope) {
    const source=p.source;
    const act=key=>run(async()=>{
      if(registry.current!==p||p.sourceUnavailable||reader.source!==source)return;
      if(key==='copy'||key==='revision')return copyPageLink(source,key==='revision'?ref.revision:null);
      if(key.startsWith('start-'))return notebookStartsOf().show({kind:key.slice(6),source,link:pageLink(source.owner_scope,ref.id),host:$('source-body').parentElement,anchor:button,current:()=>registry.current===p&&!p.sourceUnavailable});
      const opener=p.opener;$('reader-close').click();
      if(await openNotebook(ref.id,{opener})){
        const page=openedNotebook(ref.id);
        if(key==='edit')return;
        page?.menuItems({rail:true}).find(item=>item.key===key&&!item.disabled)?.act();
      }
    });
    if (!source.deleted) items.unshift(...pagePinItems(ref.id, source.owner_scope));
    items.push(...notebookReaderMenuItems(source,act,copy));
  }
  if (reader.quotable) items.push({ label: 'Quote selection', glyph: 'quote', act: () => reader.quote() });
  const message = ref?.kind === 'message';
  if (message) readerPaletteControls(items);
  else if (reader.layoutChoice) items.push({ label: reader.layoutChoice, glyph: 'layout', act: () => reader.toggleLayout() });
  (ref?.kind==='memory'?openNotebookMenu:openMessageMenu)({ anchor: host ?? button, at, items, reader: message, fit: message, label: ref?.kind === 'memory' ? 'This page' : 'This message', sheet: true });
}
// Terminal state belongs to its exact message, even when a receipt arrives after a Reader step.
function learnQuestionState({ message_id, question }) {
  if (!question) return;
  const known = questionStates.learn(message_id, question);
  const item = feedMessages().get(message_id);
  let waitingChanged = false;
  if (item) {
    if (item.added_edit_asks?.length && item.author_id === bootstrap.actor) {
      waitingChanged = JSON.stringify(known.waiting_on ?? []) !== JSON.stringify(item.question?.waiting_on ?? []);
      item.awaiting_ask_reply = Boolean(known.waiting_on?.length);
      item.awaiting_reply = item.awaiting_ask_reply || item.awaiting_edit_ask === true;
    } else if (known.check_closed === true && item.author_id === bootstrap.actor) {
      waitingChanged = item.awaiting_reply === true || item.awaiting_ask_reply === true;
      item.awaiting_reply = false;
      item.awaiting_ask_reply = false;
    }
    item.question = known;
  }
  const source = registry.current?.source;
  if (source?.source_ref?.kind === 'message' && source.source_ref.id === message_id) {
    const wasAnswering = source.question?.can_answer_by_reply === true;
    source.question = known;
    reader.paintOrigin(source);
    if (wasAnswering !== (known.can_answer_by_reply === true)) reader.paintChoice();
  }
  const card = cardIn(messageEntries.get(message_id)), author = card?.querySelector('.message-author');
  if (author && item) {
    paintCardAuthor(author, item);
    if (known.check_closed === true || item.added_edit_asks?.length) paintAwaiting(card, item);
    paintCardChoiceRows(card, item);
    paintReactions(card, item, bootstrap.actor, bootstrap.actor_kind, document, null, { nameOf: displayActor });
  }
  if (waitingChanged && !views.directMessages) keepListAnchor(() => feedOf().updateReading([message_id]), null, { openingActs: true });
  paintReaderThumb$();
}
// The actor's withdrawal event also covers replies whose original is outside
// this page. Their existing authorized context can be updated without a read.
function learnWithdrawnReplyContext(messageId, messages) {
  views.rememberParentWithdrawal(messageId);
  let changed = false;
  for (const reply of messages.values()) {
    if (reply.reply_to !== messageId || !reply.reply_to_author || reply.reply_to_withheld || reply.reply_to_withdrawn) continue;
    reply.reply_to_withdrawn = true;
    changed = true;
    const entry = messageEntries.get(reply.id);
    if (entry) paintReplyContext(cardIn(entry), reply, messages);
  }
  return changed;
}
// A message's withdrawal is permanent and belongs only to that identity, even after a Reader step.
function learnQuestionWithdrawal({ message_id, withdrawal }) {
  questionStates?.learn(message_id, { state: 'withdrawn', waiting_on: [], may_resolve: false, ...withdrawal });
  const messages = feedMessages(), item = messages.get(message_id);
  learnWithdrawal(item, withdrawal);
  const card = cardIn(messageEntries.get(message_id)), author = card?.querySelector('.message-author');
  if (author && item) { paintCardAuthor(author, item); paintReactions(card, item, bootstrap.actor, bootstrap.actor_kind, document, null, { nameOf: displayActor }); }
  if (card && item) paintCardChoiceRows(card, item);
  if (learnWithdrawnReplyContext(message_id, messages) || item) stackMessages();
  menu?.paint();
  const source = registry.current?.source;
  if (source?.source_ref?.kind === 'message' && source.source_ref.id === message_id) {
    learnWithdrawal(source, withdrawal); reader.paintOrigin(source);
  }
}
function learnMessageRemoval({ message_id, removal }) {
  if (reader.pendingSource?.source.source_ref.id === message_id) {
    registry.cancelOpen();
    reader.finishClose();
    status('This message was removed.', 'note');
  }
  questionStates?.remove(message_id);
  if (typeof removeChoiceReply === 'function') removeChoiceReply(message_id);
  if (typeof clearAnswerFeedbackReply === 'function') clearAnswerFeedbackReply(document, message_id);
  // Bind the shared terminal map before learnRemoval paints. A separate head
  // or its pending read then sees the same fact as the loaded page.
  dossierHeads?.sync(views.messages, views.removals);
  views?.learnRemoval(message_id, removal);
  if (typeof stackFeed !== 'undefined') stackFeed?.shelf?.removed(message_id, removal);
  if (removal.kind === 'unsent' && views?.dossierPaging) refreshDossierCounts();
  const item = feedMessages().get(message_id), entry = messageEntries.get(message_id), card = cardIn(entry);
  if (entry) dropCardDocuments(entry);
  if (messageEdit?.id === message_id && !messageEdit.presentation) leaveEdit(messageEdit, { closing: true });
  if (removal.kind === 'unsent') { if (entry) dropCardImages(entry); entry?.remove(); messageEntries.delete(message_id); clearVisitNew(message_id); }
  else if (card && item) { paintCardAuthor(card.querySelector('.message-author'), item); paintFoldWords(entry, item); paintAwaiting(card, item); paintReactions(card, item, bootstrap.actor, bootstrap.actor_kind, document, null, { nameOf: displayActor }); }
  card?.querySelector(':scope > .message-ask-choices')?.remove();
  const presentation = registry.current, source = presentation?.source;
  if (source?.source_ref?.kind === 'message' && source.source_ref.id === message_id) {
    source.removal = removal; source.removal_action = null;
    if (removal.kind === 'unsent') {
      presentation.sourceUnavailable = true; presentation.accessMessage = 'This message was unsent. Your private writing is kept.';
      source.body = ''; source.attachments = []; source.quotes = [];
      for (const editor of Object.values(presentation.editors)) { editor.unavailable = true; registry.cancelSave(editor); }
      revokeMedia(); reader.hideUnavailableSource(); paintReaderMark();
    } else { reader.paintOrigin(source); paintReaderThumb$(); }
    if (removal.kind !== 'unsent') paintReaderTitle();
  }
  menu?.paint();
}
// Who may edit which message here (message-edit-writing.mjs, mayEdit).
const updateContext = topicId => ({ viewer: bootstrap.actor, nameOf: displayActor, topicId });
const editRights = () => ({ actor: bootstrap.actor, actorKind: bootstrap.actor_kind, unavailable: topicUnavailable, reached: outcomeReached });
const editableReaderSource = source => source?.source_ref?.kind === 'message' &&
  mayEdit({ ...source, author_id: source.author }, editRights());
// What an Edit chosen from a message's ⋯ gives the focus back to: its card,
// or the line it is folded to, rather than the bar's ⋯, which goes with the light.
function editOpener(item, anchor) {
  const entry = messageEntries.get(item.id), card = entry && cardIn(entry);
  if (card?.isConnected && !card.hidden) return card;
  return entry?.querySelector('.fold-line') ?? anchor ?? $('main');
}
function makeMessageEditWriting(id, source, store) {
  return new MessageEditWriting({ message: { id, revision: revisionOf(source), body: source.body ?? '', attachments: source.attachments ?? [],
    whisper: source.whisper, private_to: source.private_to, addressees: source.addressees, added_edit_asks: source.added_edit_asks },
    bootstrap, api, store, imageRegistry: registry, authority: () => registry.runtime.current,
    ...(Number.isSafeInteger(bootstrap.limits?.edit_hold_ms) ? { holdMs: bootstrap.limits.edit_hold_ms } : {}),
    read: async () => {
      const latest = checkedView(await api.view('source', { source_ref: { kind: 'message', id } }, { readClass: 'foreground' }), bootstrap.instance_id);
      return { revision: revisionOf(latest), body: latest.body, attachments: latest.attachments ?? [], added_edit_asks: latest.added_edit_asks ?? [] };
    } });
}
async function editMessageInCard(id, point = null, surface = null) {
  if (holdCardReplyRestores || messageEdit) return;
  const shownTopicId = topic?.id, shownViews = views, access = listAccessEpoch, gesture = readingGesture;
  const item = () => surface ? surface.item : feedMessages().get(id);
  // The send can refresh the topic header and replace the visible row while
  // Core opens the edit. Keep the request on the same topic and message.
  const current = () => !retired && topic?.id === shownTopicId && views === shownViews && access === listAccessEpoch &&
    !authorityReviewPending() && !registry.disposed && !reader.dialog.open &&
    (surface ? surface.current() : messageEntries.has(id)) && mayEdit(item(), editRights());
  if (!current()) return;
  const session = messageEdit = { id, surface };
  const stillEditing = () => messageEdit === session && current();
  const ownsOpening = () => stillEditing() && readingGesture === (point?.gesture ?? gesture);
  try {
    let source = item();
    if (source.preview) {
      source = checkedView(await api.view('source', { source_ref: { kind: 'message', id } },
        { readClass: 'foreground' }), bootstrap.instance_id);
      if (source.withheld || source.removal) return;
    }
    if (!ownsOpening()) return;
    const store = await messageEditStore({ instance_id: bootstrap.instance_id, actor_id: bootstrap.actor, message_id: id });
    if (!ownsOpening()) { store.close(); return; }
    const writing = session.writing = makeMessageEditWriting(id, source, store);
    await writing.load();
    if (!ownsOpening()) return;
    await writing.start();
    if (point?.release) await point.release;
    if (!ownsOpening()) { await writing.abandon({ keepDraft: true }); return; }

    let card, view;
    const host = node('div', null, 'message-edit message-edit-in-card');
    host.setAttribute('role', 'group');
    host.setAttribute('aria-label', 'Edit your message');
    const mount = surface?.hold ?? keepListAnchor;
    mount(() => {
      if (surface) card = surface.card;
      else {
        const entry = messageEntries.get(id);
        if (messageWindows?.isMoved(id)) messageWindows.sync();
        else if (!revealPendingQuestion(entry)) reveal(entry, { full: true, open: true, landing: true });
        card = opened(messageEntries.get(id));
      }
      const words = card.querySelector(':scope > .message-preview');
      const scroller = card.closest('.message-window-body');
      const scrollTop = scroller?.scrollTop;
      view = session.view = new MessageEdit({ host, writing, words, doc: document, nameOf: displayActor,
        cardMembers: () => whisperPeople().members(source.topic_id ?? shownTopicId),
        beforeSave: () => { session.savePlace = captureWritingPlace(card); },
        cancel: () => leaveEdit(session), done: state => run(() => finishEdit(session, state)) });
      const marker = words.querySelector('.reply-echo-marker');
      if (marker?.getClientRects().length) {
        const line = words.getBoundingClientRect(), button = marker.getBoundingClientRect();
        const style = window.getComputedStyle(marker);
        const end = style.direction === 'rtl' ? line.right - button.left : button.right - line.left;
        view.field.style.textIndent = `${end + parseFloat(style.marginInlineEnd)}px`;
        host.style.setProperty('--edit-marker-x', `${button.left - line.left}px`);
        host.style.setProperty('--edit-marker-y', `${button.top - line.top}px`);
        view.body.append(marker);
        session.replyMarker = marker;
      }
      words.before(host);
      card.dataset.cardEdit = '';
      if (scrollTop) scroller.scrollTop = scrollTop;
    });
    menu?.paintBar();
    session.host = host;
    session.opener = card;
    session.focusGesture = readingGesture;
    host.addEventListener('click', event => {
      session.focusGesture = readingGesture;
      event.stopPropagation();
    });
    host.addEventListener('keydown', event => {
      session.focusGesture = readingGesture;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || view.field.composing) return;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        if (!writing.sending) leaveEdit(session);
      } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault(); event.stopPropagation(); if (!view.save.disabled) view.save.click();
      }
    });
    status('');
    focusMessageEdit(view.field, point);
    await writing.resume();
  } catch (error) {
    if (ownsOpening()) status(error);
    if (session.writing?.started) await session.writing.abandon({ keepDraft: true });
    leaveEdit(session);
  } finally {
    if (!session.host) {
      session.writing?.close();
      leaveEdit(session);
    }
  }
}
// The Reader's More menu edits its current source. When a source has no feed
// card here, open its Reader first so the existing edit controls can show it.
async function editMessage(id, opener, point = null) {
  if (messageEdit) return;
  const shown = () => reader.dialog.open && registry.current?.source?.source_ref?.kind === 'message' &&
    registry.current.source.source_ref.id === id && !registry.current.sourceUnavailable;
  const opened = !shown();
  if (opened) await openSource({ kind: 'message', id }, opener);
  const p = registry.current;
  if (!shown() || messageEdit || !editableReaderSource(p.source)) return;
  let store;
  try { store = await messageEditStore({ instance_id: bootstrap.instance_id, actor_id: bootstrap.actor, message_id: id }); }
  catch (error) { reader.notice(error); return; }
  const ownsOpening = () => shown() && registry.isSourceCurrent(p) && (!point || point.gesture === readingGesture);
  if (!ownsOpening() || messageEdit) { store.close(); return; }
  const writing = makeMessageEditWriting(id, p.source, store);
  const session = messageEdit = { id, writing, opener, opened, presentation: p };
  const stillOpening = () => messageEdit === session && ownsOpening();
  const failedOpening = error => {
    if (stillOpening()) reader.notice(error);
    if (messageEdit === session) messageEdit = null;
    writing.close();
  };
  // The edit mode shows only once the device draft is read and Core opened the session.
  if (point) {
    try {
      await writing.load();
      if (stillOpening()) await writing.start();
      if (point.release) await point.release;
    } catch (error) { failedOpening(error); return; }
    // A new gesture supersedes this click, and any draft it found stays kept.
    if (!stillOpening()) {
      if (messageEdit === session) messageEdit = null;
      if (writing.started) await writing.abandon({ keepDraft: true });
      writing.close();
      return;
    }
  } else {
    try { await writing.load(); await writing.start(); }
    catch (error) { failedOpening(error); return; }
    // The explicit Edit action keeps its existing Reader-close behavior.
    if (!shown() || !registry.isSourceCurrent(p)) { messageEdit = null; await writing.abandon(); writing.close(); return; }
  }
  const view = new MessageEdit({ host: $('message-edit'), writing, words: reader.sourceBody, doc: document, nameOf: displayActor,
    done: state => run(() => finishEdit(session, state)) });
  reader.notice('');
  reader.startEdit({ field: view.field, point, save: () => run(() => writing.save()), leave: ({ closing = false } = {}) => leaveEdit(session, { closing }) });
  try { await writing.resume(); }
  catch (error) { if (messageEdit === session) { reader.notice(error); await writing.abandon(); leaveEdit(session); } }
}
// The edit mode goes: its writing stays on the device unless it ended
// (saved, cancelled, discarded). A Reader opened for the edit closes, giving
// the focus back to the card; one already open goes back to the message,
// with the focus on its ⋯.
function leaveEdit(session, { closing = false, release = null, saved = false } = {}) {
  if (messageEdit !== session) return;
  messageEdit = null;
  if (!session.presentation) {
    // A completed save may disable its button and put focus on the page body.
    // Return focus only when the edit still owns it or no newer gesture took it.
    const focused = document.activeElement;
    const restoreFocus = session.host?.contains(focused) ||
      (focused === document.body && session.focusGesture === readingGesture);
    session.view?.dispose();
    if (session.host) {
      session.writing.cancelDraft();
      // Finish keeping the last input before releasing the device's store.
      session.writing.close(release ?? session.writing.serial);
    }
    const remove = () => {
      const words = session.opener?.querySelector(':scope > .message-preview');
      if (words && session.host?.contains(session.replyMarker)) placeInlineReplyMarker(words, session.replyMarker);
      session.host?.remove();
      if (session.opener) delete session.opener.dataset.cardEdit;
    };
    if (session.host?.isConnected && !retired) {
      keepListAnchor(() => { remove(); if (!closing) stackMessages(); });
      menu?.paintBar();
      if (saved) restoreEditPlace(session.savePlace, session.opener);
    } else remove();
    if (restoreFocus && !closing && !retired && session.opener?.isConnected) session.opener.focus({ preventScroll: true });
    return;
  }
  session.writing.close();
  reader.stopEdit();
  if (closing) return;
  if (session.opened && registry.isSourceCurrent(session.presentation)) { run(() => reader.close()); return; }
  if (session.opener?.isConnected) session.opener.focus({ preventScroll: true });
}
// An edit has the same card on both sides of the closing paint. Restore it
// once within the natural scroll range. Only sends need room for a receipt.
function restoreEditPlace(place, card) {
  if (!place?.current() || !place.room.contains(card) || !card.getClientRects().length) return;
  const top = card.getBoundingClientRect().top - (place.body?.getBoundingClientRect().top ?? 0);
  const delta = top - place.top;
  if (Math.abs(delta) > 1) place.port.scrollBy({ top: delta, behavior: 'instant' });
}

// The edit ended. Saved: the Reader shows the new words at once, and the
// page reads the message from Core, which says the new revision to everyone
// reading it. Use saved: the saved words Core gave in the conflict.
function finishEdit(session, state) {
  const p = session.presentation, source = p?.source, w = session.writing;
  const currentSource = () => p && source && registry.isSourceCurrent(p) && reader.dialog.open &&
    reader.source === source && !p.sourceUnavailable && !p.availabilityUnconfirmed;
  const previousAttachmentCount = source?.attachments?.length ?? 0;
  const root = p?.dossierPosition?.root_id ?? source?.dossier?.root_id;
  // The edit receipt lacks the current attachment title projection. Read
  // it with the edited opening before advancing this Reader's revision.
  const saved = state === 'saved' ? w.result : w.base;
  const refreshTitle = root === session.id && (previousAttachmentCount || saved?.attachments?.length);
  const useSaved = state === 'discarded' && (!source || revisionOf(source) < saved.revision);
  if (state === 'saved') {
    if (!refreshTitle && currentSource() && (!w.result.imagesAdded || w.result.attachments) && revisionOf(source) < w.result.revision)
      Object.assign(source, { body: w.result.body, revision: w.result.revision, edited_ms: w.result.edited_ms,
        attachments: w.result.attachments ?? source.attachments, added_edit_asks: w.result.added_edit_asks });
    shell.messageEdited(session.id);
  } else if (useSaved && !refreshTitle && currentSource()) {
    Object.assign(source, { body: saved.body, revision: saved.revision, attachments: saved.attachments ?? source.attachments });
  }
  leaveEdit(session, { saved: state === 'saved' });
  if (state === 'saved' || useSaved) {
    // A live refresh can skip the Reader while it is editing and still be
    // in flight. Supersede it only if the open Reader needs the saved revision.
    const behind = currentSource() && revisionOf(source) < saved.revision;
    freshness?.invalidate('edit:' + session.id, saved.revision, behind);
    freshness?.request();
  }
  if (currentSource()) {
    reader.redrawSource();
    if ((source.attachments?.length ?? 0) > previousAttachmentCount) sourceAttachments(p);
  }
}
// A message edited (an actor-scope edit change, or the person's own Save): the
// page's copy of it, if loaded (TopicViews, edit:<id>), an attention row
// that shows it, and an open Reader on it, which shows the new words in place
// unless it is editing that very message: then its next Save is a conflict.
async function messageEdited(key, version, read, current) {
  const id = key.slice(5);
  refreshDossierHeads(id);
  const done = await views.refresh(key, version, read, current);
  if (done === false || !current()) return done;
  const preview = reader.pendingSource?.source;
  if (preview?.source_ref?.id === id && revisionOf(preview) < version) {
    registry.cancelOpen();
    reader.finishClose();
    status('This message was edited. Open it again for the new words.', 'note');
  }
  if (attention?.last?.latest_addressed?.some(row => row?.message?.id === id)) attention.refresh();
  const p = registry.current;
  if (!reader.dialog.open || !p || p.sourceUnavailable || p.source.source_ref.kind !== 'message') return done;
  if (p.source.source_ref.id !== id) {
    const root = p.dossierPosition?.root_id ?? p.source.dossier?.root_id;
    if (root === id && await readReaderDossier(p, read, current) && current() && registry.isSourceCurrent(p)) paintReaderTitle();
    return done;
  }
  if (messageEdit?.id === id || revisionOf(p.source) >= version) return done;
  // A page item may hold only the first words: the Reader reads the whole message.
  const loaded = views.messages.get(id);
  let latest = loaded && !loaded.preview && revisionOf(loaded) >= version ? loaded : null;
  // Refused (the message is no longer readable here): the Reader keeps what it shows, and the page goes on.
  try { latest ??= await read('source', { source_ref: { kind: 'message', id } }); }
  catch (error) { if (['FORBIDDEN', 'INVALID_ARGUMENT'].includes(error?.details?.error?.code)) return done; throw error; }
  if (!current() || !registry.isSourceCurrent(p) || p.sourceUnavailable || p.availabilityUnconfirmed || messageEdit?.id === id || revisionOf(latest) <= revisionOf(p.source)) return done;
  const apply = () => {
    if (!current() || !registry.isSourceCurrent(p) || p.sourceUnavailable || p.availabilityUnconfirmed ||
        !reader.dialog.open || reader.source !== p.source || messageEdit?.id === id || revisionOf(latest) <= revisionOf(p.source)) return;
    // Hold the source revision and its reactions with the words under Copy.
    if (deferFencePaint(reader.sourceBody, apply)) return;
    const attachments = latest.attachments ?? p.source.attachments;
    const addedImages = (attachments?.length ?? 0) > (p.source.attachments?.length ?? 0);
    const position = p.dossierPosition;
    const root = position?.root_id ?? p.source.dossier?.root_id;
    const currentRoot = latest.stack_position?.root_id ?? latest.dossier?.root_id ?? root;
    const refreshTitle = root === id && currentRoot === id && (attachments?.length || p.source.attachments?.length);
    Object.assign(p.source, { body: latest.body, revision: revisionOf(latest), edited_ms: latest.edited_ms ?? null,
      struck: latest.struck ?? null, acts: latest.acts ?? p.source.acts, release_card: latest.release_card,
      question: latest.question, added_edit_asks: latest.added_edit_asks, attachments });
    if (refreshTitle) {
      const first = { body: latest.body, attachments, title_from: latest.title_from, attachment_name: latest.attachment_name };
      Object.assign(p.source, first);
      if (p.source.dossier?.root_id === id) p.source.dossier.first = first;
      if (position && !position.name) {
        p.dossierTitleFrom = first.title_from;
        p.dossierName = attachmentTitle(first) || (position.has_other_messages ? dossierPreview(first) : null);
      }
      paintReaderTitle();
    }
    reader.redrawSource();
    if (addedImages) sourceAttachments(p);
  };
  if (deferReleaseCard(reader.sourceBody, latest, apply, {
    protect: () => reader.dialog.open, current: () => current() && registry.isSourceCurrent(p) && !p.sourceUnavailable && !p.availabilityUnconfirmed && reader.dialog.open && reader.source === p.source })) return done;
  apply();
  return done;
}
// Each card whose marks of the person's own note and saved reply changed
// (TopicViews.takeYours): its author line, then what the page puts back on
// that line as it is drawn afresh (the reply arrow, the bar), and the row of
// the stack it heads, which shows its marks (paintHeadCarries).
function repaintYours(ids) {
  for (const id of ids) {
    const item = views.messages.get(id), entry = messageEntries.get(id);
    if (!item || !entry) continue;
    const card = cardIn(entry);
    paintCardAuthor(card.querySelector(':scope > .message-author'), item);
    paintHeadCarries(card, item);
  }
  // A private note keeps its card whole, including when its flag arrives
  // after the dossier was folded. The arrangement retains its visit state.
  stackFeed?.arrange();
  paintCardReading(); menu?.paint(); syncCardReplies();
}
// Each card whose words an edit changed (TopicViews.takeRevised): the edited
// message's words, its excerpt cue, its folded line, its author line's
// "Edited" and whether it reads as read, and the reply line of each loaded reply to it; then the
// conversation's own copy of each edited message (edits, loaded here or not)
// and of each reply to one, and the stacks, whose rows read first lines.
function repaintEdited(ids, edits, releaseUpdate = false) {
  const CUE = 'Excerpt · Open to read the rest';
  for (const id of ids) {
    const item = views.messages.get(id), entry = messageEntries.get(id);
    if (!item || !entry) continue;
    if (Object.hasOwn(entry.dataset, 'exchangePlaceholder')) {
      if (item.unread === true) openedIds.delete(id);
      continue;
    }
    const card = cardIn(entry);
    const applyAfterPress = (release = false) => {
      if (!retired) {
        keepListAnchor(() => repaintEdited([id], edits, release), null, { revised: [id], incoming: true });
        noteRead();
      }
    };
    if (deferReleaseCard(card, item, () => applyAfterPress(true), {
      force: releaseUpdate,
      protect: () => reader?.dialog.open && reader.source?.source_ref?.id === id,
      current: () => !retired && messageEntries.get(id) === entry && views.messages.get(id) === item && !item.removal })) continue;
    if (deferFencePaint(card, () => applyAfterPress())) continue;
    paintCardAuthor(card.querySelector(':scope > .message-author'), item);
    paintReplyContext(card, item);
    const preview = card.querySelector(':scope > .message-preview');
    const keepingWhole = reader?.card === card && item.preview;
    if (preview && !keepingWhole) {
      formatWords(preview, item.body, cardWordOptions(item, { revision: revisionOf(item), copyFences: views.directMessages ? true : 'feed',
        editableCode: !views.directMessages && mayEdit(item, editRights()), showChanges: messageChanges?.shown(item.id, revisionOf(item)) ?? true,
        displayRules: displayRules() }));
      preview.classList.remove('scroll-in-place');
      const cue = card.querySelector(':scope > .message-preview-cue');
      if (item.preview && !cue) preview.after(node('span', CUE, 'message-preview-cue'));
      else if (cue && !item.preview) cue.remove();
      else if (cue) { cue.textContent = CUE; cue.hidden = false; }
    }
    paintCardImages(card, item, cardImageBytes(id));
    layoutCardPictures(card, item, keepListAnchor);
    bindCardImageMenus(card, item);
    paintCardDocuments(card, item);
    paintReleaseCard(card, item);
    paintFoldWords(entry, item);
    paintCardChoiceRows(card, item);
    paintAnswerLinks(card, item);
    if (item.design || card.dataset.designed) paintFeedDesign(card, item);
    if (keepingWhole) {
      // Keep the old whole source while its revision is read, rather than
      // briefly shrinking this reply's source to the arriving excerpt.
      cardScroll.forget(id);
      run(async () => {
        await cardScroll.showFull(card, item, () => reader.card === card && revisionOf(views.messages.get(id)) === revisionOf(item));
        noteRead();
      });
    } else cardScroll?.forget(id, card);
    // An agent's edit of words the person had read makes the message new to them again (item 614): Core says so
    // (unread), and opening it in the Reader earlier in this visit no longer reads it.
    if (item.unread === true) openedIds.delete(id);
  }
  paintCardReading(); stackMessages(); menu?.paint();
  paintMessageContext();
}
// The source a page's link names: that revision, or the page as it stands,
// which Core is asked for by name (memory_current).
async function pageSource(page) {
  if (page.revision) return { kind: 'memory', id: page.id, revision: Number(page.revision) };
  return checkedView(await api.view('memory_current', { item_id: page.id }, { readClass: 'foreground' }), bootstrap.instance_id).source_ref;
}
function authorityReviewPending() {
  return updateState?.kind === 'authority' ||
    [...registry.sessions.values()].some(session => session.editor.authorityRecovery) ||
    registry.runtime.current.authority_id !== bootstrap.authority.authority_id ||
    registry.runtime.current.authority_epoch !== bootstrap.authority.authority_epoch;
}
function validDossierCounts(answer, topicId) {
  const counts = answer.counts;
  if (answer.topic_id !== topicId || !Number.isSafeInteger(counts?.open) || counts.open < 0 ||
      (counts.open_dossiers !== undefined &&
        (!Number.isSafeInteger(counts.open_dossiers) || counts.open_dossiers < counts.open)) ||
      !Number.isSafeInteger(counts.archived) || counts.archived < 0 ||
      (counts.trashed !== undefined && (!Number.isSafeInteger(counts.trashed) || counts.trashed < 0)) ||
      (counts.done !== undefined &&
        (!Number.isSafeInteger(counts.done) || counts.done < 0 || counts.done > counts.archived)) ||
      (counts.knowledge_unread !== undefined &&
        (!Number.isSafeInteger(counts.knowledge_unread) || counts.knowledge_unread < 0)) ||
      (counts.answer_count !== undefined &&
        (!Number.isSafeInteger(counts.answer_count) || counts.answer_count < 0)))
    throw Error('The dossier counts could not be confirmed.');
  return counts;
}
function paintDossierCounts(answer, paging, updateAnswers = true, repaintWaits = false) {
  const counts = { ...validDossierCounts(answer, paging.topicId), commit_seq: answer.commit_seq };
  if (answer.commit_seq < paging.countAt) return;
  paging.countAt = answer.commit_seq;
  paging.counts = counts;
  if (views?.dossierPaging === paging) topicAgents?.page?.topicRoster?.paintFirst();
  desktopTopicBar?.setKnowledgeUnread(counts.knowledge_unread ?? 0);
  if (updateAnswers) {
    paging.answerCount = counts.answer_count ?? 0;
    if (topic && topicAnswerCount !== paging.answerCount) paintHeader(topic);
  }
  paintAgentAttention(counts, paging, answer.commit_seq, repaintWaits);
  openDossiers?.setCount(counts.open_dossiers ?? counts.open, answer.commit_seq);
  stackFeed?.shelf?.setDossierCounts(counts);
  paintWindowGaps();
}
function paintAgentAttention(counts, paging, commit, repaintWaits = true) {
  if (!counts?.unread_by_author || !counts?.waiting_by_author || commit < (paging.agentAttentionAt ?? -1)) return;
  const previous = paging.agentAttention;
  counts = retainWaitingRoots(previous, counts, commit === paging.agentAttentionAt);
  const previousWaits = previous?.waiting_by_author ?? {};
  const waitsChanged = JSON.stringify(previousWaits) !== JSON.stringify(counts.waiting_by_author);
  const previousHeading = previous?.wait_counts ?? topic?.wait_counts;
  const headingChanged = (waitTotal(previousHeading) > 0 || waitTotal(counts.wait_counts) > 0) &&
    (previous?.first_ask_id !== counts.first_ask_id ||
      JSON.stringify(previousHeading ?? null) !== JSON.stringify(counts.wait_counts ?? null));
  const dismissed = forYouDismissals();
  const countChanged = visibleWaitTotal(previousHeading, previous?.waiting_roots, dismissed) !==
    visibleWaitTotal(counts.wait_counts, counts.waiting_roots, dismissed);
  const answerAdvanced = commit > (paging.agentAttentionAt ?? -1) && hasLocalWaitCountFeedback(document);
  paging.agentAttentionAt = commit;
  paging.agentAttention = counts;
  // The optional count projection also names older Asks with no cover link.
  // Index it once per response rather than scanning all roots per dossier.
  if (previous?.waiting_roots !== counts.waiting_roots) {
    const before = paging.waitingAsks, waiting = new Map();
    for (const row of counts.waiting_roots ?? []) {
      if (row.answers?.asks?.length) waiting.set(row.root_id, row.answers.asks);
    }
    paging.waitingAsks = waiting;
    if (repaintWaits && stackFeed) {
      const changed = root => paging.replies.get(root) &&
        JSON.stringify(before?.get(root)) !== JSON.stringify(waiting.get(root));
      if ([...waiting.keys()].some(changed) || before && [...before.keys()].some(changed))
        stackFeed.arrange();
    }
  }
  if (topic && (headingChanged || countChanged || answerAdvanced || (waitsChanged && desktopTopicBar?.active))) paintHeader(topic);
  // The first result can be zero even while the retained list still has an Ask.
  if (topic && (!previous || headingChanged || waitsChanged)) {
    if (shell.outline) shell.outline.updateCurrentRows();
    else topicRail?.updateCurrent(topicWithWaitCounts(topic));
  }
  for (const name of topicTeamNames.values()) {
    if (name.dataset.topicAgent && name.dataset.topicTeam) paintTopicAgentAttention(name, counts);
  }
  if (waitsChanged) { participantsPanel?.paintPeople(); paintVisitorRecipients(); }
  else if (desktopTopicBar?.active && participantsPanel) {
    desktopTopicBar.place(participantsPanel.pills, participantsPanel.chips, participantsPanel.presentPeople(), counts);
  }
  if (waitsChanged && topicAgents?.page?.answer) topicAgents.page.paint();
  if (waitsChanged) windowAgentCard?.paint();
  refreshPendingWaitRoots(paging);
}
function refreshPendingWaitRoots(paging) {
  const attention = paging.agentAttention;
  const at = paging.agentAttentionAt, access = listAccessEpoch;
  if (!paging.waitRootsReady || !waitTotal(attention?.wait_counts) ||
      Array.isArray(attention.waiting_roots) || paging.waitRootsRequestedAt === at ||
      !openDossierPage(paging, access)) return;
  paging.waitRootsRequestedAt = at;
  const pending = () => openDossierPage(paging, access) && paging.agentAttentionAt === at &&
    !Array.isArray(paging.agentAttention?.waiting_roots);
  void refreshDossierCounts()?.then(() => {
    if (pending()) setTimeout(async () => {
      if (!pending()) return;
      await refreshDossierCounts();
      if (pending()) paging.waitRootsRequestedAt = undefined;
    }, 250);
  });
}
function dossierWindow(paging) {
  if (!paging.hasEvicted) return null;
  const roots = new Set([...views.messages.values()].map(item => item.stack_position?.root_id ?? item.id));
  return { root_ids: [...roots].sort(), through: paging.cursor };
}
const dossierGapDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
function paintDossierGaps() {
  const paging = views?.dossierPaging;
  if (!paging?.hasEvicted) return;
  if (singleDossier?.enabled) {
    for (const control of paging.gapButtons.values()) control.remove();
    paging.gapButtons.clear();
    return;
  }
  const list = $('messages'), state = stackState(list);
  const next = new Map();
  for (const gap of paging.gaps) {
    const anchor = gap.after === null ? null : state.sections.get(gap.after) ??
      state.sections.get(state.stacks.find(stack => stack.dossier === gap.after)?.id);
    if (gap.after !== null && anchor?.parentElement !== list) continue;
    const control = paging.gapButtons.get(gap.after) ?? node('button', undefined, 'topic-dossier-gap');
    control.type = 'button'; control.dataset.dossierGap = gap.after ?? '';
    const noun = gap.count === 1 ? 'dossier' : 'dossiers';
    const dates = gap.first_ms === null ? '' : dossierGapDate.formatRange(gap.first_ms, gap.last_ms);
    const label = dates ? `Show ${gap.count} ${noun} from ${dates}` : `Show ${gap.count} missing ${noun} here`;
    if (control.textContent !== label) control.textContent = label;
    control.disabled = Boolean(paging.flight);
    control.onclick = event => run(() => loadEarlierDossiers(event.detail === 0, gap));
    if (anchor) {
      if (anchor.nextElementSibling !== control) anchor.after(control);
    } else if (list.firstElementChild !== control) list.prepend(control);
    next.set(gap.after, control);
  }
  for (const [id, control] of paging.gapButtons) if (!next.has(id)) control.remove();
  paging.gapButtons = next;
}
function refreshDossierCounts(scopeOnly = false) {
  const paging = views?.dossierPaging;
  if (!paging || !registry || registry.disposed || topicUnavailable || authorityReviewPending()) return;
  if (paging.countFlight) {
    if (!scopeOnly || JSON.stringify(dossierWindow(paging)) !== paging.countReadingWindow) paging.countDirty = true;
    return paging.countFlight;
  }
  paging.countDirty = true;
  const access = listAccessEpoch;
  paging.countFlight = (async () => {
    while (paging.countDirty && openDossierPage(paging, access)) {
      paging.countDirty = false;
      const scope = dossierWindow(paging);
      paging.countReadingWindow = JSON.stringify(scope);
      try {
        const answer = checkedView(await registry.cleanup.list(options =>
          api.view('topic_dossier_counts', { topic_id: paging.topicId, ...(scope && { window: scope }),
            ...answerDismissalArgs(bootstrap, shell.forYouDismissals) }, options)), bootstrap.instance_id);
        if (stackFeed?.singleDossierWorkflow?.flight) await stackFeed.singleDossierWorkflow.flight;
        if (!openDossierPage(paging, access)) return;
        keepListAnchor(() => {
          paintDossierCounts(answer, paging, true, true);
          if (scope && answer.commit_seq >= paging.countAt && JSON.stringify(dossierWindow(paging)) === paging.countReadingWindow) {
            if (!Array.isArray(answer.gaps) || answer.gaps.some(gap => (gap.after !== null && !scope.root_ids.includes(gap.after)) ||
              !dossierCursor(gap.cursor) || !dossierCursor(gap.through) || gap.through === null ||
              !Number.isSafeInteger(gap.count) || gap.count < 1 ||
              !(gap.first_ms === null && gap.last_ms === null ||
                Number.isSafeInteger(gap.first_ms) && Number.isSafeInteger(gap.last_ms) &&
                gap.first_ms >= -8640000000000000 && gap.first_ms <= gap.last_ms && gap.last_ms <= 8640000000000000)))
              throw Error('The missing dossier ranges could not be confirmed.');
            paging.gaps = answer.gaps;
            paging.gapReadFailed = false;
            paintDossierGaps();
            paintWindowGaps();
          }
        });
      } catch {
        if (scope && openDossierPage(paging, access)) {
          paging.gapReadFailed = true;
          keepListAnchor(paintWindowGaps);
        }
      }
    }
  })().finally(() => {
    paging.countFlight = null;
    if (paging.gapReadFailed && openDossierPage(paging, access)) keepListAnchor(paintWindowGaps);
  });
  if (paging.gapReadFailed) keepListAnchor(paintWindowGaps);
  return paging.countFlight;
}
function openDossierPage(paging, access) {
  return paging === views?.dossierPaging && access === listAccessEpoch && !retired && !topicUnavailable &&
    !registry.disposed && !authorityReviewPending();
}
function dossierCursor(value) {
  return value === null || Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}
function admitDossierPage(page, paging, initial = false, windowReadStart = views.windowKnowledge, recovering = false) {
  const { dossiers, next_cursor: cursor, newest_seq: newest } = page;
  if (!Array.isArray(dossiers) || !Array.isArray(page.items) || !Number.isSafeInteger(newest) || newest < 0 ||
      !dossierCursor(cursor))
    throw Error('The dossier page could not be confirmed.');
  const roots = new Map(dossiers.map(row => [row.root_id, row.message_cursor]));
  if (roots.size !== dossiers.length || [...roots].some(([id, earlier]) =>
        typeof id !== 'string' || !page.items.some(item => item.id === id && item.stack_position?.root_id === id) ||
        earlier !== null && (!Number.isSafeInteger(earlier) || earlier < 1)) ||
      page.items.some(item => !roots.has(item.stack_position?.root_id)))
    throw Error('The dossier page does not match its roots.');
  validDossierCounts(page, paging.topicId);
  const applied = views.messagesPage({ ...page, next_cursor: null }, {
    initial, anchored: !initial, cursor: Number.MAX_SAFE_INTEGER, sparse: true, draw: false, windowReadStart,
  });
  if (!applied) return false;
  for (const [root, earlier] of roots) {
    if (views.messages.has(root) && (earlier === null || !paging.replies.has(root))) paging.replies.set(root, earlier);
  }
  if (initial) {
    views.newest = paging.newest = newest;
    paging.topicVersion = page.relevant_versions.topic;
  }
  if (!recovering) paging.cursor = cursor;
  paintDossierCounts(page, paging, initial);
  paintViews('messages');
  if (paging.hasEvicted) refreshDossierCounts(true);
  return true;
}
function coveredLanding(entry) {
  if (!entry?.hidden) return null;
  const target = entry.closest('.reply-stack')?.querySelector(`.dossier-cover [data-question-source="${CSS.escape(entry.dataset.id)}"]`);
  return target?.getClientRects().length ? target : null;
}
function dossierSection(root) {
  const state = stackState($('messages'));
  const section = state.sections.get(root) ?? state.sections.get(state.stacks.find(stack => stack.dossier === root)?.id);
  return section && !preparedDossierOf(section) && section.getClientRects().length ? section : null;
}
async function loadEarlierDossiers(focus = false, gap = null) {
  const paging = views?.dossierPaging;
  if (singleDossier?.enabled || !paging || !gap && !paging.cursor || paging.flight || !openDossierPage(paging, listAccessEpoch)) return;
  const access = listAccessEpoch, windowReadStart = views.windowKnowledge, y = window.scrollY;
  const cursor = gap ? gap.cursor : paging.cursor;
  const args = { topic_id: paging.topicId, ...(cursor && { cursor }), ...(gap && { through: gap.through }) };
  const loaded = focus ? new Set(views.messages.keys()) : null;
  paging.flight = displayRead(api, 'topic_dossiers', args, async () => {
    const frontier = registry.cleanup.foreground();
    try { return await frontier.read(options => api.view('topic_dossiers', args, options)); }
    finally { frontier.release(); }
  }, { whileBusy: () => openDossierPage(paging, access) });
  paintWindowGaps(); paintDossierGaps();
  try {
    const page = checkedView(await paging.flight, bootstrap.instance_id);
    await pressHold.over();
    if (!openDossierPage(paging, access) || !admitDossierPage(page, paging, false, windowReadStart, Boolean(gap))) return;
    if (focus && window.scrollY === y) {
      const added = page.dossiers.find(row => !loaded.has(row.root_id) && dossierSection(row.root_id));
      dossierSection(added?.root_id)?.querySelector('.stack-toggle, .message-card')?.focus({ preventScroll: true });
    }
  } finally {
    paging.flight = null;
    if (openDossierPage(paging, access)) { paintWindowGaps(); paintDossierGaps(); }
  }
}
async function loadDossierMembers(root, cursor = null, wanted = null, current = () => true,
  { background = false, pin = null, stopAt = null, keepPage = false, batch = null, keepEarlier = false } = {}) {
  const paging = views?.dossierPaging, access = listAccessEpoch, windowReadStart = views.windowKnowledge;
  if (!paging || !openDossierPage(paging, access)) return false;
  const returning = keepPage && !background && singleDossier?.returning?.place?.root === root;
  const epoch = views.windowEpoch, frontier = background || returning ? null : registry.cleanup.foreground();
  const readCurrent = () => current() && openDossierPage(paging, access);
  try {
    const readPage = async args => {
      const read = options => api.view('topic_messages', args, options);
      // The Dock can succeed before the saved dossier's own page fails.
      // Give each retry a fresh deadline and release the slot between attempts.
      if (returning) return checkedView(await displayRead(api, 'topic_messages', args, async () => {
        const attempt = registry.cleanup.foreground();
        try { return await attempt.read(read); }
        catch (error) {
          if (readCurrent()) openDossiers.releaseForMemberRetry();
          throw error;
        } finally { attempt.release(); }
      }, { whileBusy: readCurrent }), bootstrap.instance_id);
      return checkedView(await (frontier ? frontier.read(read) :
        read({ readClass: 'background', whileBusy: readCurrent, batch })), bootstrap.instance_id);
    };
    const topic_id = paging.topicId;
    const wantedIds = Array.isArray(wanted) ? wanted : wanted ? [wanted] : [];
    const ids = root && !views.messages.has(root) ? [...new Set([root, ...wantedIds])] : wantedIds;
    const pages = wanted ? await readNamedMessagePages(ids, batch => readPage({ topic_id, message_ids: batch }), readCurrent)
      : [{ page: await readPage({ topic_id, dossier_id: root, exchange_layout: true, limit: background ? 30 : 12,
        ...(cursor === null ? {} : { cursor }) }) }];
    if (background && stackFeed?.singleDossierWorkflow?.flight) await stackFeed.singleDossierWorkflow.flight;
    await pressHold.over();
    if (!readCurrent() || !pages || pages.some(({ batch, page }) => !Array.isArray(page.items) ||
        batch && (page.next_cursor !== null || page.items.length !== batch.length ||
          new Set(page.items.map(item => item.id)).size !== batch.length) ||
        page.items.some(item => item.topic_id !== topic_id || batch && !batch.includes(item.id) ||
          (!background || !wanted) && item.stack_position?.root_id !== root))) return false;
    // A restored dossier stops at the saved older boundary even if the server page extends past it.
    const admittedPages = pages.map(({ page }) => Number.isSafeInteger(stopAt) && page.items[0]?.seq < stopAt
      ? { ...page, items: page.items.filter(item => item.seq >= stopAt), next_cursor: stopAt } : page);
    // Pin the entire in-window page until the window takes it. A trimmed page cannot advance its cursor.
    const pagePins = keepPage ? admittedPages.flatMap(page => page.items.map(item => item.id)) : [];
    const addedPins = [...new Set([root, pin, ...wantedIds, ...pagePins])].filter(id => id && !windowTargets.has(id));
    for (const id of addedPins) windowTargets.add(id);
    try {
      for (const page of admittedPages) {
        const applied = views.messagesPage(page, { anchored: true, cursor: Number.MAX_SAFE_INTEGER, sparse: true,
          draw: false, windowReadStart, reserveArrival: keepPage, ...(background ? { windowEpoch: epoch } : {}) });
        if (!applied) return false;
        // Refreshing the layout for an address must not send Earlier back
        // over pages already read. A null cursor means we reached the start.
        const earlier = keepEarlier ? paging.replies.get(root) : undefined;
        if (!wanted && (earlier === undefined || page.next_cursor === null ||
            earlier !== null && page.next_cursor < earlier)) paging.replies.set(root, page.next_cursor);
      }
      paintViews('messages');
      return true;
    } finally {
      for (const id of addedPins) windowTargets.delete(id);
    }
  } finally { frontier?.release(); }
}
async function dossierRootForMessage(id) {
  const resident = views.messages.get(id);
  if (resident) return resident.stack_position?.root_id ?? null;
  const access = listAccessEpoch, paging = views.dossierPaging;
  const source = checkedView(await registry.cleanup.list(options =>
    api.view('source', { kind: 'message', id }, options)), bootstrap.instance_id);
  if (!openDossierPage(paging, access) || source.topic_id !== topic.id) return null;
  return source.dossier?.root_id ?? null;
}
async function landAtDossierHeader(root, offset = null, wanted = null, { current = () => true, reveal: revealHeader = false, snoozed = false, keepSaved = false, beforeRead, landWindow } = {}) {
  if (!root) return false;
  const loaded = singleDossier?.enabled ? views.dossierPaging?.replies.has(root) && views.messages.has(root)
    : dossierSection(root) || revealHeader && views.messages.has(root);
  const needsRead = !loaded || wanted && !views.messages.has(wanted);
  if (needsRead) {
    try {
      if (beforeRead) {
        if (!await beforeRead || !current()) return false;
      }
      if (!await loadDossierMembers(root, null, null, current)) return false;
      if (wanted && !views.messages.has(wanted)) await loadDossierMembers(root, null, wanted, current);
    } catch (error) {
      if (['FORBIDDEN', 'NOT_FOUND', 'INVALID_ARGUMENT', 'SOURCE_UNAVAILABLE'].includes(error?.details?.error?.code)) return false;
      throw error;
    }
  }
  if (!current()) return false;
  if (landWindow && await landWindow()) return true;
  if (!current()) return false;
  if (stackFeed?.noticePage) leaveDockNotices();
  let section;
  if (singleDossier?.enabled && !singleDossier.root) {
    await startSingleDossier({ serial: landingSerial, explicit: root, current });
    if (!current() || singleDossier.root !== root) return false;
    section = singleDossier.section();
  } else if (singleDossier?.enabled) section = await ensureSingleDossier(root, current, !needsRead);
  else {
    if (revealHeader && !dossierSection(root)) {
      const position = views.messages.get(root)?.stack_position;
      if (!position?.below || position.starred?.length || snoozed && position.aside_until_ms) stackFeed?.land(root);
    }
    section = dossierSection(root);
  }
  if (!section || !current()) return false;
  const top = offset ?? (feedViewportTop() + 16);
  const list = $('messages');
  if (wanted && (!views.dossierPaging?.replies.get(root) || stackState(list).exchangeViews.get(root)) &&
      views.messages.get(wanted)?.dossier_exchange?.labelled) {
    const entry = messageEntries.get(wanted);
    if (entry) opened(reveal(entry, { full: true, open: true, landing: true }));
  }
  const anchor = offset === null ? dossierHandle(section) ?? section : section;
  if (roomy) { roomy(); roomy = null; }
  landDossierAnchor(list, anchor, top, keepSaved);
  if (keepSaved && window.scrollY > 0)
    savedDossierHold = { root, offset: anchor.getBoundingClientRect().top, y: window.scrollY, serial: landingSerial, saved: true };
  rememberListAnchor(true);
  return true;
}
function feedViewportTop() {
  return (window.visualViewport?.offsetTop ?? 0) + scrollPadding(getComputedStyle(document.documentElement), 'Top');
}

function landDossierAnchor(list, anchor, top, saved) {
  // A saved coordinate may predate the panels above the feed. Clamp it to
  // the document's own range. Only an explicit action can extend that range.
  const delta = saved ? anchor.getBoundingClientRect().top - top : holdRoom(list, anchor, top, undefined, true);
  const wanted = window.scrollY + delta;
  window.scrollBy({ top: delta, behavior: 'instant' });
  if (roomy) roomy.scrollY = window.scrollY;
  // A long message can finish rendering after the first landing. Only a
  // shortfall at the bottom can be made up by the feed gaining height.
  if (anchorWatch) anchorWatch.resume = saved && wanted > window.scrollY + 1 ?
    { anchor, top, y: window.scrollY, serial: landingSerial, gesture: readingGesture } : null;
}

function atFeedStart() {
  // During a compensated scroll, the reader can still be inside top room.
  return window.scrollY <= (roomy?.topRoom ?? 0);
}

function singleDossierPlace() {
  const section = singleDossier?.section();
  if (!section) return undefined;
  if (atFeedStart()) return { atTop: true };
  const offset = section.getBoundingClientRect().top;
  const top = feedViewportTop();
  const original = section.querySelectorAll(':scope > [data-id], :scope > .stack-replies > [data-id]');
  const entry = [...original].find(entry => entry.getClientRects().length > 0 && entry.getBoundingClientRect().bottom > top);
  return { offset, id: entry?.dataset.id, cardTop: entry?.getBoundingClientRect().top };
}

function prepareSingleDossier(root, current, background = false) {
  if (root === NOTICE_DOCK_ROOT) return false;
  return views.messages.has(root) && views.dossierPaging.replies.has(root) ||
    loadDossierMembers(root, null, null, current, { background, keepPage: true });
}

function selectSingleDossier(root, allowKept) {
  if (!singleDossier.canCenter(root, allowKept)) return null;
  const view = singleDossier, place = singleDossierPlace();
  const previous = place ? view.root : null;
  const inspectingKept = view.inspectingKept;
  if (root !== view.root) view.select(root, place, allowKept && !view.canCenter(root));
  else if (!place) paintSingleDossier();
  const section = view.section();
  if (!section) view.select(previous === root ? null : previous, undefined, inspectingKept);
  else {
    view.returning = null;
    view.putAwayRoot = null;
  }
  return section;
}

function ensureSingleDossier(root, current, cached, allowKept = false) {
  if (!current()) return null;
  const section = selectSingleDossier(root, allowKept);
  // A resident page can outlive its rendered cards. Refill it once for the
  // current landing, while keeping the previously visible center in place.
  if (section || !cached) return section;
  return loadDossierMembers(root, null, null, current, { keepPage: true })
    .then(loaded => loaded && current() ? selectSingleDossier(root, allowKept) : null);
}

async function openSingleDossier(root, { restore = true, focus = true, still = () => true, fromPins = false,
  fromPost = false, savedPlace = null, allowKept = false, serial = ++landingSerial } = {}) {
  const view = singleDossier, access = listAccessEpoch;
  const current = () => view?.enabled && view === singleDossier && canReadOpenDossiers() &&
    serial === landingSerial && access === listAccessEpoch && still();
  if (!current() || !root) return false;
  if (view.root === root) stackFeed?.singleDossierWorkflow?.restoreSource();
  if (root === NOTICE_DOCK_ROOT) return openDockNotices({ restorePrevious: false, serial });
  // A resident selection reaches its paint in the click's own turn.
  const prepared = prepareSingleDossier(root, current);
  if (!(prepared === true || await prepared) || !current()) return false;
  const place = restore && root !== view.root ?
    (savedPlace?.atTop || Number.isFinite(savedPlace?.offset) ? savedPlace : view.positions.get(root)) : null;
  if (place?.id && !views.messages.has(place.id)) {
    try { await loadDossierMembers(root, null, place.id, current, { keepPage: true }); }
    catch (error) {
      if (!['FORBIDDEN', 'NOT_FOUND', 'SOURCE_UNAVAILABLE'].includes(error?.details?.error?.code)) throw error;
    }
    if (!current()) return false;
  }
  if (stackFeed?.noticePage) leaveDockNotices();
  const selected = ensureSingleDossier(root, current, prepared === true, allowKept);
  const section = selected instanceof Promise ? await selected : selected;
  if (!section || !current()) return false;
  const title = section.querySelector('.stack-head') ?? section;
  const list = $('messages');
  let oldEntry = place?.id && messageEntries.get(place.id);
  if (oldEntry && section.contains(oldEntry) && !oldEntry.getClientRects().length && !coveredLanding(oldEntry))
    oldEntry = reveal(oldEntry, { full: true, open: true, landing: true });
  const atCard = Boolean(oldEntry && section.contains(oldEntry) && oldEntry.getClientRects().length && Number.isFinite(place.cardTop));
  if (roomy) { roomy(); roomy = null; }
  // Measure only the strip. The previous selection can leave temporary space on the list.
  const strip = fromPins && $('topic-pins');
  const bounds = strip && !strip.hidden && strip.getBoundingClientRect();
  const showStrip = bounds?.height > 0 && bounds.height < innerHeight * .6;
  const anchor = atCard ? oldEntry : place && !place.id ? section : showStrip ? strip : title;
  // Extra room on the list cannot move the strip, which is its preceding sibling.
  const landingTop = feedViewportTop() + 16;
  const top = atCard ? place.cardTop : place && anchor === section ? place.offset :
    anchor === strip ? Math.min(landingTop, bounds.top + window.scrollY) : landingTop;
  if (place?.atTop) window.scrollBy({ top: -window.scrollY, behavior: 'instant' });
  else landDossierAnchor(list, anchor, top, Boolean(place));
  // Like an automatic queue choice, a topic return must not focus
  // a card and open its tools over the first line of the message.
  if (focus && !savedPlace?.single && !(fromPost && inline?.writingDossier)) {
    title.tabIndex = -1;
    (atCard ? cardIn(oldEntry) ?? title : title).focus({ preventScroll: true });
  }
  rememberListAnchor(true);
  return true;
}

function paintSingleDossier({ modeChanged = false } = {}) {
  if (!singleDossier || retired) return;
  if (modeChanged) {
    leaveDockNotices();
    if (!singleDossier.enabled) singleDossier.returning = null;
  }
  if (singleDossier.available) openDossiers.mountPinnedButton(desktopTopicBar?.bar);
  if (modeChanged && singleDossier.enabled && singleDossierStarted) {
    const field = document.activeElement?.closest('textarea, input, [contenteditable]');
    const root = field?.closest('#messages .reply-stack')?.dataset.dossier;
    singleDossier.root = root ?? null;
    if (!root) run(() => startSingleDossier());
  }
  const root = singleDossier.enabled ? singleDossier.root : undefined;
  const list = $('messages');
  if (root === undefined && !list.hasAttribute('data-single-dossier-view')) return;
  list.toggleAttribute('data-single-dossier-view', root !== undefined);
  if (modeChanged) {
    freshness?.invalidate('acts', 0, true);
    freshness?.request();
  }
  // Keep the row and its counts together at the old position until landing.
  const workflow = stackFeed?.singleDossierWorkflow;
  if (!workflow?.promotingSwipe && !(workflow?.promotingArchive &&
      workflow.defer('current', () => openDossiers.setCurrent(singleDossier.root ?? null, true))))
    openDossiers.setCurrent(root ?? null, true);
  if (!stackFeed) return;
  if (root) stackFeed.state.waiting.delete(root);
  const refreshArrivals = root !== stackFeed.singleDossierRoot && singleDossier.enabled &&
    (pruneOffCenterArrivals() || [newAboveButton, newBelowButton].some(pill => pill && !pill.hidden));
  stackFeed.singleDossierRoot = root;
  if (modeChanged) keepListAnchor(stackMessages);
  else {
    stackFeed.arrange(null, null, null, { keepAnchor: false });
    paintDossierSourceStatus();
    if (hasPendingSendCards(list)) paintSubmittedWriting();
  }
  if (refreshArrivals) {
    paintNewAbove();
    paintNewBelow();
  }
}

async function startSingleDossier({ serial = ++landingSerial, saved = null, explicit = null, current = () => true,
  openingPage = null } = {}) {
  const access = listAccessEpoch;
  const still = () => singleDossier.enabled && canReadOpenDossiers() && serial === landingSerial && access === listAccessEpoch && current();
  const whenVisible = () => document.addEventListener('visibilitychange', () => {
    if (still()) run(() => startSingleDossier({ serial, saved, explicit, current }));
  }, { once: true });
  if (document.visibilityState !== 'visible') { whenVisible(); return; }
  const view = singleDossier;
  const pending = view.returning;
  if (pending) pending.retry = null;
  const visit = view.starting = Symbol();
  // Use only the fresh opening admitted by initialLanding. The complete
  // list still owns selection, grouped Notices and interactive tiles.
  if (openingPage?.next_cursor && view.quietAtOpen(openingPage, { topicId: topic.id, explicit, saved }))
    view.quietOpening = { visit, counts: openingPage.counts };
  view.notify();
  try {
    // setSingleDossierMode already queued a full read after paint. A
    // resident selection need not wait for every page of the right rail.
    if (saved && (topicAgents || topicKnowledgeHost)) return;
    const held = view.openingRoot(openingPage, { explicit, saved });
    if (held && still() && await openDossiers.openBeforeRail(() =>
      view.openRestored(held, { still, serial, explicit, saved }))) return;
    if (!still()) return;
    const loaded = await openDossiers.loadForCenter((answer, valid) => {
      const current = () => still() && view.starting === visit && valid() &&
        document.visibilityState === 'visible' && !(saved && (topicAgents || topicKnowledgeHost));
      if (!current()) return false;
      const root = view.firstPageRoot(answer, { explicit, saved, openingPage });
      if (view.quietOpening?.visit === visit && (root || answer.items.some(row => row.unread || row.wait_counts?.questions))) {
        view.quietOpening = null;
        view.notify();
      }
      return root && view.openRestored(root, { still: current, serial, explicit, saved });
    });
    if (!loaded || !still()) return;
    if (document.visibilityState !== 'visible') { whenVisible(); return; }
    if (saved && (topicAgents || topicKnowledgeHost)) return;
    await view.restore(loaded, { still, serial, explicit, saved });
    // A hidden document, failed read or superseded landing has not ruled
    // the saved dossier out. Only a completed search can settle on empty.
    if (pending && still() && view.returning === pending && !topicAgents && !topicKnowledgeHost)
      view.returning = null;
  } catch (error) {
    // A refill can follow either a failed Dock read or a failed member
    // read. Only the visit that still owns this saved place may resume.
    if (pending && view.starting === visit && view.returning === pending && still()) pending.retry = () => {
      if (view.returning === pending && still()) run(() => startSingleDossier({ serial, saved, explicit, current }));
    };
    throw error;
  } finally {
    if (view.starting === visit) {
      view.quietOpening = null;
      view.starting = null;
      view.notify();
    }
  }
}

async function refreshDossierViewPreference() {
  const view = singleDossier, access = listAccessEpoch;
  if (!view?.workflow || !canReadOpenDossiers()) return;
  const answer = checkedView(await registry.cleanup.list(options => api.view('capabilities', {}, options)), bootstrap.instance_id);
  if (view === singleDossier && access === listAccessEpoch && canReadOpenDossiers())
    view.learn(answer.steady_dossier_order);
}

async function chooseDossierView(enabled) {
  const view = singleDossier, dock = openDossiers;
  if (!view?.available || !canReadOpenDossiers() || dock.viewChanging) return;
  dock.viewChanging = true;
  dock.paintViewMode();
  try {
    const revision = view.preference.revision;
    const { authority_id, authority_epoch } = registry.runtime.current;
    // If the transport lost the receipt, retry the same operation while the
    // setting is still at the revision it was meant to change.
    const envelope = view.pending?.expected.order_revision === revision ? view.pending : {
      v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(), kind: 'dossier_order.set',
      target: {}, args: { enabled }, expected: { order_revision: revision, authority: { authority_id, authority_epoch } },
    };
    view.pending = envelope;
    const receipt = await api.command(envelope);
    view.pending = null;
    if (!canReadOpenDossiers() || view !== singleDossier) return;
    if (receipt.status === 'committed') view.learn(receipt.result);
    else {
      await refreshDossierViewPreference();
      if (view.enabled !== enabled) throw Error('The dossier view could not be saved. Try again.');
    }
  } catch (error) {
    if (canReadOpenDossiers()) await refreshDossierViewPreference().catch(() => {});
    if (view.enabled !== enabled) throw error;
  } finally {
    dock.viewChanging = false;
    dock.paintViewMode();
  }
}

function dossierHeaderVisible(root) {
  if (!stackFeed?.dossierInFeed(root) || (panes.things?.isOpen() && !panes.things.wide?.matches)) return false;
  if (openDossiers?.popup.open && !panes.things?.wide?.matches) return false;
  const header = dossierHandle(dossierSection(root));
  const rect = header?.getBoundingClientRect(), viewport = window.visualViewport;
  const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
  if (!rect?.height || rect.top < feedViewportTop() || rect.bottom > bottom) return false;
  const popup = openDossiers?.popup.open && openDossiers.popup.getBoundingClientRect();
  return !popup || rect.right <= popup.left || rect.left >= popup.right || rect.bottom <= popup.top || rect.top >= popup.bottom;
}

async function openDockDossierWindow(root, point, opener, still) {
  const windows = messageWindows, gesture = readingGesture;
  const current = () => still() && gesture === readingGesture && windows === messageWindows && windows?.current();
  if (!current()) return;
  if (!feedMessages().has(root)) {
    const loaded = await loadDossierMembers(root, null, null, current, { keepPage: true });
    if (!current()) return;
    if (!loaded) throw Error('This dossier is unavailable or has moved.');
  }
  windows.openDossierFromDock(root, point, opener);
}

// While a row or unread dot loads, a live dismissal may clear the old
// center. Keep the user's jump in charge of selecting the replacement.
async function followDossierJump(open) {
  const view = singleDossier;
  if (!view?.enabled) return open();
  const jump = view.pendingJump = {};
  try { return await open(); }
  finally { if (view.pendingJump === jump) view.pendingJump = null; }
}

async function jumpOpenDossier(root, still = () => true, { focus = true, action = 'open', snoozed = false } = {}) {
  if (singleDossier?.enabled) {
    panes.things?.leave();
    // While a cold destination loads, the old section still occupies space.
    // Selecting its row brings it back. Only an explicit Close can dismiss it.
    const toggle = action === 'toggle' && !stackFeed?.singleDossierWorkflow?.hiddenSource;
    if ((toggle || action === 'close') && singleDossier.root === root && singleDossier.section())
      return stackFeed.putDossierAway(root);
    return followDossierJump(() => openSingleDossier(root, { focus, still, allowKept: true }));
  }
  const serial = ++landingSerial;
  const current = () => canReadOpenDossiers() && landingSerial === serial && still();
  panes.things?.leave();
  releaseTopArrivals();
  if (!await landAtDossierHeader(root, null, null, { current, reveal: true, snoozed })) {
    if (current()) status('This dossier is no longer available in the feed.');
    return;
  }
  const section = dossierSection(root);
  const card = section.dataset.unframed === 'true' && cardIn(messageEntries.get(root));
  const header = card && !card.hidden ? card : dossierHandle(section) ?? section;
  if (!header.hasAttribute('tabindex')) header.tabIndex = -1;
  header.focus({ preventScroll: true });
  openDossiers?.setCurrent(root);
  openDossiers?.ringRailDossier(root);
  return true;
}

async function jumpOpenDossierUnread(root, still = () => true) {
  const serial = ++landingSerial, topicId = topic.id, gesture = readingGesture, access = listAccessEpoch;
  const current = () => canReadOpenDossiers() && landingSerial === serial && topic.id === topicId &&
    readingGesture === gesture && listAccessEpoch === access && still();
  panes.things?.leave();
  let answer;
  try {
    answer = await registry.cleanup.list(options => api.view('dossier_oldest_unread', { topic_id: topicId, root_id: root }, options));
  } catch (error) {
    if (current()) throw error;
    return;
  }
  if (!current()) return;
  checkedView(answer, bootstrap.instance_id);
  const wanted = answer.oldest_unread;
  if (answer.topic_id !== topicId || answer.root_id !== root ||
      wanted !== null && (typeof wanted?.id !== 'string' || !Number.isSafeInteger(wanted.seq) || wanted.seq < 1))
    throw Error('The dossier’s oldest unread message could not be confirmed.');
  if (wanted && await landUnreadMessage(wanted, { root, still: current })) return true;
  if (current()) return jumpOpenDossier(root, still);
}

function canReadOpenDossiers() {
  return !retired && !topicUnavailable && !authorityReviewPending() && !registry?.disposed;
}

let railTag = null;

function savedRailTag() {
  if (!topic?.id) return null;
  return shell.railTags(bootstrap)?.get(topic.id) ?? null;
}

function chooseRailTag(tag) {
  if (!registry || !topic?.id || !canReadOpenDossiers() || railTag?.key === tag?.key) return;
  const picks = shell.railTags(bootstrap);
  if (!picks) return;
  panes.things?.dossierSetMenu.dismiss(true);
  panes.things?.dossierSelection.clear();
  railTag = tag;
  if (tag) picks.set(topic.id, tag);
  else picks.delete(topic.id);
  openDossiers?.setTag(tag);
  stackFeed?.shelf?.tagChanged(tag);
  shell.tagChanged();
}

// Share the initial tagged Dock read. Shelf actions can change the split
// without changing any Open row, so never reuse a completed page on refresh.
async function taggedDossierCounts(tag) {
  const dock = openDossiers, page = dock?.railPage;
  const current = () => dock === openDossiers && railTag?.key === tag.key;
  if (page?.tag?.key === tag.key && !page.counts && await dock.currentRows() && page === dock.railPage && page.counts)
    return page.counts;
  if (current()) return (await readOpenDossiers({ limit: 1 }, current, tag)).counts;
}

function learnRailTagCount({ key, count, count_more: more }) {
  if (railTag?.key !== key || railTag.count === count && railTag.count_more === more) return;
  railTag.count = count;
  railTag.count_more = more;
  shell.tagChanged();
}

function projectOpenDossierRow(row) {
  const editor = registry?.cards.get(row.root_id)?.editors.reply;
  const replyDraft = Boolean(stackFeed?.singleDossierWorkflow?.view.enabled &&
    (row.reply_draft || editor && written(editor.draft)));
  if (replyDraft !== Boolean(row.reply_draft)) row = { ...row, reply_draft: replyDraft };
  if (!row.waits) return row;
  const cover = stackFeed?.dossierCover(row.root_id, { alone: true })?.cover;
  const checking = (topic?.asks ?? []).filter(ask => ask.checking);
  const waits = (cover?.waiting ?? []).filter(wait => !wait.met && !wait.snoozed?.length);
  const own = waits.filter(wait => (wait.actor_id ?? cover.owner) === bootstrap.actor &&
    !checking.some(ask => ask.message_id === wait.ask_id));
  const open = topic?.asks?.filter(ask => activeAskFor(ask, bootstrap.actor)) ?? [];
  const pending = topicWaitFeedback(document, topic, bootstrap.actor, askRevision)?.asks ?? [];
  const root = ask => feedMessages().get(ask.message_id)?.stack_position?.root_id ??
    (ask.message_id === row.root_id ? row.root_id : null);
  const answered = own.some(wait => waitingAnswered(document, wait)) ||
    open.some(ask => root(ask) === row.root_id && !pending.includes(ask));
  const payload = cover?.payload;
  const needsAcceptance = pendingPayload(payload) && cover.owner === bootstrap.actor;
  if (!answered || needsAcceptance || own.some(wait => !waitingAnswered(document, wait)) ||
      pending.some(ask => activeAskFor(ask, bootstrap.actor) && (!root(ask) || root(ask) === row.root_id))) return row;
  const stage = checking.some(ask => root(ask) === row.root_id) ? 'Checking'
    : waits.some(wait => (wait.actor_id ?? cover.owner) !== bootstrap.actor) ? 'Waiting'
    : payload?.kind === 'release' || payloadShipment(payload) ? releasePayloadStage(payload)
    : payload ? (payload.done ? 'Accepted' : 'Delivered') : cover?.sections ? 'Working' : 'Open';
  return { ...row, waits: false, stage: row.stage === 'Waiting on you' ? stage : row.stage };
}

async function readOpenDossiers(args, current, tag, { whileBusy } = {}) {
  const topicId = topic.id;
  const center = stackFeed?.singleDossierWorkflow;
  const workflow = center?.view.enabled ? { one_dossier: true } : {};
  let answer;
  try {
    answer = checkedView(await registry.cleanup.list(options =>
      api.view(tag ? 'topic_open_dossiers_by_tag' : 'topic_open_dossiers',
        { topic_id: topicId, ...args, ...workflow, ...(tag ? { name: tag.name } : { include_notices: true }) },
        { ...options, whileBusy })), bootstrap.instance_id);
  } finally {
    // Even a read started before lift repaints the Dock on success or error.
    if (center?.flight) await center.flight;
  }
  if (!current()) return answer;
  validDossierCounts(answer, topicId);
  if (tag && answer.key !== tag.key) throw Error('The open dossier tag could not be confirmed.');
  if (!Number.isSafeInteger(answer.commit_seq) || answer.commit_seq < 0 ||
      !dossierCursor(answer.next_cursor) || !Array.isArray(answer.items) || answer.items.length > args.limit ||
      (answer.snoozed !== undefined && (!Array.isArray(answer.snoozed) || answer.snoozed.some(row =>
        typeof row?.root_id !== 'string' || typeof row.title !== 'string' ||
        !Number.isSafeInteger(row.until_ms) || row.until_ms <= 0 ||
        !Number.isSafeInteger(row.aside_revision) || row.aside_revision <= 0))) ||
      (answer.notice_count !== undefined && (!Number.isSafeInteger(answer.notice_count) || answer.notice_count < 0 ||
        answer.notice_count > (answer.counts.open_dossiers ?? answer.counts.open) ||
        !Number.isSafeInteger(answer.notice_unread) || answer.notice_unread < 0)) ||
      answer.next_cursor !== null && !answer.items.length ||
      answer.items.some(row => typeof row.root_id !== 'string' || typeof row.title !== 'string' ||
        (row.notice !== undefined && (!Number.isSafeInteger(row.notice?.seq) || row.notice.seq < 1 ||
          !Number.isSafeInteger(row.notice.aside_revision) || row.notice.aside_revision < 0)) ||
        (row.reply_draft !== undefined && typeof row.reply_draft !== 'boolean') ||
        (row.unread_through != null && (!Number.isSafeInteger(row.unread_through) || row.unread_through < 1)) ||
        !Number.isSafeInteger(row.unread) || row.unread < 0 || typeof row.waits !== 'boolean' || typeof row.starred !== 'boolean' ||
        (row.kept !== undefined && row.kept !== true) || (row.placement !== undefined &&
          (!Number.isSafeInteger(row.placement?.observed_through) || row.placement.observed_through < 1 ||
          !(row.placement.through === null || Number.isSafeInteger(row.placement.through) && row.placement.through >= 0) ||
          !Number.isFinite(row.placement.order_key) || typeof row.placement.aside_keep !== 'boolean' ||
          !Number.isSafeInteger(row.placement.aside_revision) || row.placement.aside_revision < 0 ||
          row.placement.place_revision !== undefined &&
            (!Number.isSafeInteger(row.placement.place_revision) || row.placement.place_revision < 0) ||
          !Number.isSafeInteger(row.placement.trash_revision) || row.placement.trash_revision < 0)) ||
        !(row.kind === null || typeof row.kind === 'string') || !(row.stage === null || typeof row.stage === 'string')) ||
      new Set(answer.items.map(row => row.root_id)).size !== answer.items.length)
    throw Error('The open dossier list could not be confirmed.');
  return answer;
}

function leaveDockNotices() {
  const feed = stackFeed, page = feed?.noticePage;
  if (!page) return;
  feed.noticePage = null;
  feed.list.removeAttribute('data-notices-page');
  page.header.remove();
  // A single remaining notice has no group to reopen. Keep its original
  // retry reachable until the operation settles, even outside Notices.
  if (feed.archivingNotice === page) noticeRetry(page, false, $('page-notices'));
  openDossiers?.setNoticesOpen(false);
  feed.arrange(null, null, null, { keepAnchor: false });
  singleDossier?.notify();
  return page;
}

function syncDockNotices() {
  const feed = stackFeed, dock = openDossiers, page = feed?.noticePage;
  if (!page) return;
  const request = page.sync = {};
  const rows = dock.noticeRows();
  if (page.busy || page.action) return;
  if (rows.length > 1) page.lastCard = false;
  if (rows.length < (page.lastCard ? 1 : 2)) {
    leaveDockNotices();
    if (!singleDossier?.enabled) window.scrollTo({ top: page.previous.scrollY, behavior: 'instant' });
    else run(() => startSingleDossier({ explicit: page.previous.root }));
    return;
  }
  if (rows.length === page.roots.size && rows.every(row => page.roots.has(row.root_id))) {
    // The dock can confirm an Unstar without changing which notices are here.
    updateNoticeControls(page, feed.list);
    return;
  }
  const paging = views.dossierPaging, access = listAccessEpoch;
  const current = () => feed === stackFeed && dock === openDossiers && feed.noticePage === page && page.sync === request &&
    openDossierPage(paging, access);
  const roots = new Map(rows.map(row => [row.root_id, row.notice.seq]));
  for (const root of page.roots.keys()) if (!roots.has(root)) page.roots.delete(root);
  if (roots.size === page.roots.size) {
    feed.arrange();
    return;
  }
  const windowReadStart = views.windowKnowledge;
  run(async () => {
    const cards = await readDockNoticeCards(roots, paging.topicId, current);
    if (!cards || !current()) return;
    const previous = page.roots;
    page.roots = roots;
    if (!admitDockNoticeCards(cards, roots, windowReadStart)) {
      page.roots = previous;
      paintViews('messages');
    }
  });
}

async function readDockNoticeCards(roots, topicId, current) {
  const ids = [...roots.keys()].filter(id => !views.messages.has(id));
  const pages = [];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    const read = await readNamedMessagePages(batch, async message_ids =>
      checkedView(await api.view('topic_messages', { topic_id: topicId, message_ids },
        { readClass: 'foreground', whileBusy: current }), bootstrap.instance_id), current);
    if (!read) return;
    pages.push(...read);
  }
  await pressHold.over();
  if (!current()) return;
  if (pages.some(({ batch, page }) => !Array.isArray(page.items) || page.items.length !== batch.length ||
      new Set(page.items.map(item => item.id)).size !== batch.length ||
      page.items.some(item => !batch.includes(item.id) || item.topic_id !== topicId ||
        item.seq !== roots.get(item.id) || item.withheld)))
    throw Error('The notices could not be confirmed. Open Dossiers and try again.');
  return pages;
}

function admitDockNoticeCards(pages, roots, windowReadStart) {
  for (const { page } of pages) {
    if (!views.messagesPage(page, { anchored: true, cursor: Number.MAX_SAFE_INTEGER, sparse: true,
      draw: false, windowReadStart })) return false;
  }
  if ([...roots.keys()].some(root => !views.messages.has(root))) return false;
  for (const root of roots.keys()) stackFeed.state.waiting.delete(root);
  paintViews('messages');
  return true;
}

async function openDockNotices({ restorePrevious = true, serial = ++landingSerial } = {}) {
  const dock = openDossiers, feed = feedOf(), paging = views.dossierPaging;
  if (feed.noticePage) {
    const header = feed.noticePage.header;
    header.querySelector('h2').focus({ preventScroll: true });
    header.scrollIntoView({ block: 'start', behavior: 'instant' });
    return true;
  }
  const access = listAccessEpoch;
  const current = () => dock === openDossiers && feed === stackFeed && serial === landingSerial && openDossierPage(paging, access);
  try {
    const rows = await dock.loadNoticeRows();
    if (!current() || rows.length < 2) return false;
    const roots = new Map(rows.map(row => [row.root_id, row.notice.seq]));
    const windowReadStart = views.windowKnowledge;
    const pages = await readDockNoticeCards(roots, paging.topicId, current);
    if (!pages || !current()) return false;
    const latest = new Set(dock.noticeRows().map(row => row.root_id));
    for (const root of roots.keys()) if (!latest.has(root)) roots.delete(root);
    if (roots.size < 2) return false;
    const previous = { scrollY: window.scrollY, root: restorePrevious ? singleDossier?.root : null };
    const header = node('header', '', 'notices-page-heading');
    const title = node('h2', 'Notices');
    title.tabIndex = -1;
    const detail = node('small', '', 'notices-page-detail');
    const heading = node('div', '', 'notices-page-label');
    heading.append(title, detail);
    const close = node('button', 'Put away'), archive = node('button', 'Archive');
    close.type = archive.type = 'button';
    close.onclick = () => run(() => changeDockNotices(false));
    archive.onclick = () => run(() => changeDockNotices(true));
    header.append(heading, close, archive);
    const { authority_id, authority_epoch } = registry.runtime.current;
    const authority = { authority_id, authority_epoch };
    // Reattach the same operation and revision fences, including a retained
    // retry. Never start a second batch against a still-pending notice.
    const page = feed.archivingNotice ?? { requests: new Map(), topicId: paging.topicId, authority };
    feed.noticePage = Object.assign(page, { roots, header, detail, previous, lastCard: false,
      more: (root, anchor) => {
        if (feed !== stackFeed || feed.noticePage !== page || !anchor.isConnected) return;
        const item = feed.messages().get(root), entry = messageEntries.get(root);
        if (!item || !entry?.isConnected) return;
        menu.light(entry);
        openMessageMore(item, anchor);
      },
      // A card loses its star optimistically. Wait for its placement to catch up.
      awaitingUnstar: root => !feed.state.starred.has(root) &&
        (feed.pending.get(root)?.some(mark => mark.starred === false) || dock.unfiltered.items.get(root)?.starred),
      controls: [close, archive], putAway: (archived, root) => run(() => changeDockNotices(archived, root)) });
    feed.list.setAttribute('data-notices-page', '');
    // Feed already has a null selection, so clear() may not notify us.
    if (singleDossier?.wheelhouse?.visit?.feed) singleDossier.wheelhouse.clear();
    dock.setNoticesOpen(true);
    panes.things?.leave();
    singleDossier?.clear();
    if (!admitDockNoticeCards(pages, roots, windowReadStart)) {
      leaveDockNotices();
      paintViews('messages');
      throw Error('The notices could not all be loaded. Open Dossiers and try again.');
    }
    if (page.action) updateNoticeControls(page, feed.list);
    if (singleDossier) singleDossier.returning = null;
    title.focus({ preventScroll: true });
    header.scrollIntoView({ block: 'start', behavior: 'instant' });
    return true;
  } finally {
    if (dock === openDossiers && !feed.noticePage) dock.setNoticesOpen(false);
  }
}

async function changeDockNotices(archive, root = null, checked = null) {
  const feed = stackFeed, dock = openDossiers, owner = registry, access = listAccessEpoch;
  const page = feed?.noticePage ?? feed?.archivingNotice;
  if (!page || page.busy || !canReadOpenDossiers()) return;
  const current = () => feed === stackFeed && dock === openDossiers && owner === registry && access === listAccessEpoch &&
    canReadOpenDossiers() && owner.runtime.current.authority_id === page.authority.authority_id &&
    owner.runtime.current.authority_epoch === page.authority.authority_epoch;
  const write = async ({ kind, target, args, revision }) => {
    if (!current()) throw Error('This page changed. Open Dossiers again.');
    const key = JSON.stringify([kind, target, args, revision]);
    let request = page.requests.get(key);
    if (!request) {
      request = kind === 'stack.aside'
        ? stackActEnvelope({ instanceId: bootstrap.instance_id, authority: page.authority, kind, args,
          item: { id: target.message_id, acts: { aside_revision: revision } } })
        : { v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(), kind, target, args,
          expected: { authority: page.authority } };
      page.requests.set(key, request);
    }
    let receipt;
    if (checked) {
      receipt = checked;
      checked = null;
    } else try {
      const offset = action.offset;
      receipt = await api.command(request, { onChecked: answer => {
        if (kind !== 'stack.batch_undo' && current() && (feed.noticePage ?? feed.archivingNotice) === page &&
            page.action === action &&
            action.offset === offset && page.requests.get(key) === request)
          run(() => changeDockNotices(archive, root, answer));
      } });
    } catch (error) {
      if (error.checking) throw Object.assign(error, { uncertain: true });
      receipt = error.details;
    }
    if (receipt?.instance_id !== request.instance_id || receipt.operation_id !== request.operation_id ||
        receipt.kind !== kind || receipt.recorded !== true || !['rejected', 'committed'].includes(receipt.status) ||
        receipt.error?.code === 'INTERNAL_ERROR')
      throw Object.assign(Error('The notice change was not confirmed. Try again.'), { uncertain: true });
    if (receipt.status !== 'committed' || receipt.result?.topic_id !== page.topicId) {
      page.requests.delete(key);
      throw Error(receipt.error?.details?.refusals?.[0]?.message ?? receipt.error?.message ?? 'The notices changed. Open Dossiers again.');
    }
    return receipt;
  };
  const refresh = () => {
    if (!current()) return;
    dock.invalidate();
    attention?.refresh();
    freshness?.request({ refresh: true });
  };
  const target = { topic_id: page.topicId };
  if (noticeDisabled(page, archive, root)) return;
  if (!page.action) {
    const visible = new Set([...feed.list.querySelectorAll(':scope > [data-notice-card]')].map(card => card.dataset.dossier));
    const rows = dock.noticeRows().filter(row => (!root || root === row.root_id) && page.roots.has(row.root_id) && visible.has(row.root_id));
    if (!rows.length) return;
    // A star deliberately keeps archived dossiers in Dossiers. Do not silently
    // remove it or send a notice to a different place from the one requested.
    if (root && archive && (rows[0].starred || feed.state.starred.has(root))) {
      const hint = node('div', '', 'notice-star-hint');
      const words = node('span', 'Starred notices stay in Dossiers. Remove the star to archive this notice.');
      words.setAttribute('role', 'status');
      const remove = node('button', 'Unstar');
      remove.type = 'button';
      remove.onclick = () => {
        if (feed.noticePage !== page || page.busy || page.action) return;
        feed.unstar({ message_id: root });
        dossierSection(root)?.querySelector('[data-notice-action=dossier]')?.focus({ preventScroll: true });
      };
      hint.append(words, remove);
      page.starHint = { root, hint };
      feed.arrange();
      remove.focus();
      return;
    }
    page.starHint?.hint.remove();
    page.starHint = null;
    page.action = { archive, root, offset: 0, archived: [], rows, index: [...visible].indexOf(root) };
  }
  const action = page.action;
  const { rows, archived } = action;
  const limit = bootstrap.limits?.dossier_batch_targets ?? 100;
  let finished = true;
  page.busy = true;
  feed.setNoticeArchive(page, true);
  updateNoticeControls(page, feed.list);
  try {
    while (action.offset < rows.length) {
      const batch = rows.slice(action.offset, action.offset + limit);
      const change = noticeChange(page.topicId, batch, archive, root);
      const finishReading = change.args.targets?.map(({ message_id, through }) => captureArchiveReading(message_id, through, true)) ?? [];
      const receipt = await write(change);
      if (archive && receipt.result.changed) archived.push(receipt);
      if (root && !archive && receipt.result.changed && current()) {
        const { through, order_key, aside_keep } = rows[0].placement;
        const item = { id: root, acts: { aside_revision: receipt.result.aside_revision } };
        feed.remember(() => {
          run(async () => {
            if (!current()) return;
            try {
              await feed.confirmedAct('stack.aside', item, { through, key: order_key,
                ...(through !== null && aside_keep && { keep: true }) });
            } finally { refresh(); }
          });
          return false;
        }, { kind: 'kept-dossier' });
      }
      action.offset += batch.length;
      if (current()) for (const finish of finishReading) finish();
    }
    if (!current() || feed.noticePage !== page) return;
    if (root) {
      page.sync = null;
      page.roots.delete(root);
      // A person working down the list can deal with the last notice here.
      // Unrelated live promotions still use the usual two-notice threshold.
      page.lastCard = page.roots.size === 1;
      if (page.roots.size) {
        feed.arrange();
        return;
      }
    }
    leaveDockNotices();
    if (singleDossier?.enabled && page.previous.root) await openSingleDossier(page.previous.root);
    else if (current()) window.scrollTo({ top: page.previous.scrollY, behavior: 'instant' });
    if (!current() || feed.noticePage) return;
    const returnTo = [dock.pinnedButton, dock.button, dock.rail?.part.disclosure]
      .find(button => button?.getClientRects().length);
    returnTo?.focus({ preventScroll: true });
  } catch (error) {
    finished = !error.uncertain;
    throw error;
  } finally {
    page.busy = false;
    if (finished) {
      feed.setNoticeArchive(page, false);
      page.action = null;
    }
    if (feed.noticePage === page) {
      updateNoticeControls(page, feed.list);
      if (root) {
        const buttons = feed.list.querySelectorAll('[data-notice-card] [data-notice-action="' + (archive ? 'archive' : 'dossier') + '"]');
        (page.retry ?? buttons[Math.min(action.index, buttons.length - 1)])?.focus();
      }
    } else if (!finished && current() && feed.archivingNotice === page)
      noticeRetry(page, false, $('page-notices'));
    if (finished && archived.length && current()) {
      const count = archived.reduce((total, receipt) => total + receipt.result.changes.length, 0);
      const remaining = archived.slice().reverse();
      let dismiss;
      const offerUndo = words => {
        const undo = feed.remember(() => {
          dismiss?.();
          run(async () => {
            try {
              while (remaining.length) {
                await write({ kind: 'stack.batch_undo', target: { ...target, operation_id: remaining[0].operation_id }, args: {} });
                remaining.shift();
              }
            } catch (error) {
              if (error.uncertain && current()) offerUndo('Undo was not confirmed. Try again.');
              throw error;
            } finally { refresh(); }
          });
          return false;
        }, { kind: 'notice-archive' });
        dismiss = feed.showDossierUndo(words, undo, 'Notices', page);
      };
      offerUndo(`Archived ${count} ${count === 1 ? 'notice' : 'notices'}`);
    }
    refresh();
  }
}

async function readKeptDossierRoot(root, current) {
  const topicId = topic.id;
  const answer = checkedView(await registry.cleanup.list(options =>
    api.view('topic_messages', { topic_id: topicId, message_ids: [root] }, options)), bootstrap.instance_id);
  if (!current()) return null;
  const item = answer.items?.[0];
  if (answer.items?.length !== 1 || item.id !== root || item.topic_id !== topicId || item.withheld ||
      (item.removal && item.removal.kind !== 'retracted') || item.stack_position?.root_id !== root || item.stack_position.trashed)
    throw Error('This dossier is unavailable or has moved.');
  return item;
}

function unstarOpenDossier(root, row) {
  if (holdCardReplyRestores) return;
  return run(async () => {
    const feed = feedOf(), topicId = topic.id, epoch = listAccessEpoch;
    const current = () => canReadOpenDossiers() && topic.id === topicId && stackFeed === feed && listAccessEpoch === epoch;
    return feed.onceKeptDossier(root, async () => {
      const item = await readKeptDossierRoot(root, current);
      if (!item || !row.isConnected) return;
      const position = item.stack_position;
      if (!position.below || !position.starred?.length) return;
      const undo = await feed.unstarKeptDossier(item, current);
      if (!undo || !current()) return;
      const latest = await readKeptDossierRoot(root, current);
      if (latest?.stack_position.below && !latest.stack_position.starred?.length) return undo;
    });
  });
}

function trashOpenDossier(root, row) {
  if (holdCardReplyRestores || !canReadOpenDossiers()) return;
  const projection = openDossiers?.rowProjection(row);
  if (projection?.root_id !== root || !projection.kept || !projection.placement || openDossiers.placements.get(root)?.pending) return;
  const { placement, title } = projection;
  const item = { id: root, topic_id: topic.id, body: title, acts: { trash_revision: placement.trash_revision } };
  const feed = feedOf();
  return feed.setTrash(item, true, {
    through: feed.observedThrough(root, placement.observed_through), undoKind: 'kept-dossier', dossierTitle: title, projected: true,
    center: feed.singleDossierWorkflow?.dismissal(root),
  });
}

function showOpenDossierUndo(words, undo, dossierTitle, dockNotice = false, whenShown, removed) {
  if (!undo || !openDossiers || !canReadOpenDossiers()) return;
  const roster = openDossiers;
  const notice = roster.showUndo(words, undo, { host: reader.dialog.open ? reader.dialog : undefined, dossierTitle, removed, whenShown });
  if (dockNotice) notice.classList.add('dossier-done-notice');
  return () => roster.dismissUndo(notice);
}

function placeOpenDossier(projection, row, { unread = false, undo } = {}) {
  if (holdCardReplyRestores || !canReadOpenDossiers()) return;
  const { root_id: root, placement: before, title } = projection;
  if (!before) return openDossiers.announce('This dossier is unavailable or has moved.');
  const roster = openDossiers, feed = feedOf(), epoch = listAccessEpoch;
  const samePage = () => canReadOpenDossiers() && roster === openDossiers && stackFeed === feed && listAccessEpoch === epoch;
  return feed.onceKeptDossier(root, async () => {
    const returning = projection.kept === true;
    const args = undo ?? (returning ? { through: null, key: before.order_key } :
      { through: feed.observedThrough(root, before.observed_through), keep: true });
    const local = { through: args.through, aside_keep: args.keep === true,
      aside_revision: before.aside_revision + 1, pending: true };
    const previous = roster.placements.get(root);
    const item = { id: root, topic_id: topic.id, body: title, acts: { aside_revision: before.aside_revision }, stack_position: before };
    const shelf = feed.archiveShelf();
    if (!undo) shelf?.land(root);
    const departure = !undo && !returning && shelf?.departing(dossierSection(root));
    const from = !undo && returning && row.getBoundingClientRect();
    const gesture = readingGesture;
    const openedPopup = roster.popup.open, popupOpener = roster.popupOpener;
    const openedRail = panes.things?.isOpen(), y = window.scrollY;
    let refused = false, cancelFlight, returnLanding;
    roster.placements.set(root, local);
    roster.paint();
    const done = feed.placeRailDossier(item, args, !undo && returning ? before.place_revision : undefined);
    if (departure) shelf.fly(departure, root, row);
    if (!undo && !returning) {
      row.focus({ preventScroll: true });
      roster.markRailFocus();
      roster.announce(`${title} is not in the feed`);
    }
    if (!undo && returning) {
      roster.close(false);
      const still = () => !refused && samePage() && readingGesture === gesture;
      const jump = unread ? jumpOpenDossierUnread : jumpOpenDossier;
      run(async () => {
        const landing = jump(root, still);
        returnLanding = landingSerial;
        const jumped = await landing;
        if (jumped) returnLanding = landingSerial;
        const section = jumped && still() && dossierSection(root);
        if (section && from.width && from.height) cancelFlight = shelf?.back(from, section, { scroll: false });
      });
    }
    const result = await done;
    if (!samePage()) return;
    if (result.refused) {
      refused = true;
      cancelFlight?.();
      shelf?.land(root);
      if (previous) roster.placements.set(root, previous);
      else roster.placements.delete(root);
      roster.paint();
      if (!undo && returning && readingGesture === gesture && landingSerial === returnLanding) {
        if (roomy) { roomy(); roomy = null; }
        window.scrollTo({ top: y, behavior: 'instant' });
        if (openedPopup && !roster.popup.open) roster.open(roster.heading, popupOpener);
        else if (openedRail && !panes.things?.isOpen()) panes.things?.open();
        if (row.getClientRects().length) row.focus({ preventScroll: true });
      }
      roster.showUndo(result.refused);
      return;
    }
    local.aside_revision = result.aside_revision;
    local.pending = false;
    if (!undo && result.changed) {
      const saved = { ...projection, kept: local.through !== null,
        placement: { ...before, aside_revision: result.aside_revision } };
      const reverse = { through: before.through, key: before.order_key, ...(before.aside_keep && { keep: true }) };
      const restore = feed.remember(() => {
        dismiss?.();
        run(() => placeOpenDossier(saved, row, { undo: reverse }));
        return false;
      }, { kind: 'kept-dossier' });
      const dismiss = showOpenDossierUndo(returning ? `Brought back “${title}”` : `Closed “${title}”`, restore, title);
    }
  });
}

function landKeptDossier(projection, row, unread = false) {
  return placeOpenDossier(projection, row, { unread });
}

function openKeptDossierMenu(item, projection, row, at, moveItems) {
  const { id, topic_id } = item, title = projection.title, roster = openDossiers;
  const showUndo = (words, undo) => {
    if (openDossiers === roster && undo) undo.dismissNotice = showOpenDossierUndo(words, undo, title);
  };
  const items = [
    ...(!item.removal && !item.withdrawal && coverWritingAvailable(topic_id)
      ? [dossierReplyMenuItem(() => run(() => openDossierReply(item, row)))] : []),
    { label: 'Back to the feed', glyph: 'back', act: () => run(() => landKeptDossier(projection, row)) },
    ...moveItems,
    ...(projection.starred ? [{ label: 'Unstar', glyph: 'star', act: async () => {
      const undo = await unstarOpenDossier(id, row);
      const action = item.stack_position.aside_keep || stackFeed?.dossierInFeed(id) ? 'Unstarred' : 'Unstarred and archived';
      showUndo(`${action} “${title}”`, undo);
    } }] : []),
    dossierCoverChoice(item, { id, dossier: id, head: item, replies: [] }),
    { label: 'Tags…', glyph: 'dossier', act: () => tagDossierFrom(item, { anchor: row }) },
    wikiFilingChoice(item, row, title),
    { label: 'Copy link', glyph: 'link', act: () => run(() => copyLink(topic_id, id)) },
    ...(!item.stack_position.aside_done ? [markDoneMenuItem(() => {
      if (openDossiers !== roster || topicUnavailable || topic?.id !== topic_id) return;
      stackFeed?.markDone({ id, head: item, replies: [], archivedProjection: true }, { dossierTitle: title, focus: false });
    })] : []),
    { label: 'Move to Trash', glyph: 'trash', keys: '⌘⌫', act: () => trashOpenDossier(id, row) },
  ];
  return openMessageMenu({ anchor: row, at, items: items.filter(Boolean), label: 'Kept dossier', sheet: true, selectRow: false });
}

function menuSnoozedDossier(anchor, at, row) {
  const owner = snoozeOwner(), dock = openDossiers;
  if (!owner) return null;
  const wake = async () => {
    if (dock !== openDossiers || !canReadOpenDossiers()) return;
    try {
      await sendTimer(owner, row.root_id, row.until_ms, true, row.aside_revision);
    } catch (error) {
      if (dock === openDossiers) failed(error);
    } finally {
      if (dock === openDossiers) dock.invalidate();
    }
  };
  return openMessageMenu({ anchor, at, label: 'Snoozed dossier', sheet: true,
    items: [{ label: 'Wake now', glyph: 'clock', act: wake }] });
}

async function menuOpenDossier(root, row, at, current, projection, moveItems) {
  if (projection?.kept === true) {
    const item = await readKeptDossierRoot(root, current);
    const position = item?.stack_position;
    if (position?.below && (position.aside_keep || position.starred?.length)) return openKeptDossierMenu(item, projection, row, at, moveItems());
    if (item) openDossiers?.invalidate();
    return null;
  }
  if (!views.messages.has(root)) await loadDossierMembers(root, null, null, current);
  const item = current() && views.messages.get(root);
  if (item?.stack_position?.root_id === root) return openTopicDossierMenu(item, row, moveItems(), at);
}
function dossierPlace() {
  const topicId = topic.id, key = JSON.stringify(['theseus.topicPlace', bootstrap.instance_id, bootstrap.actor, topicId]);
  const navigation = performance.getEntriesByType('navigation')[0]?.type;
  let saved = null;
  try {
    const place = JSON.parse(sessionStorage.getItem(key));
    // A rail switch can retire an unscrolled center before pagehide can
    // measure it. A root alone still means the natural top of the topic.
    if (place?.single === true && !Number.isFinite(place.offset)) place.atTop = true;
    // A Feed scroll offset only applies to reload and history. A chosen
    // center also belongs to an ordinary visit through the outline.
    if (place?.single === true || navigation === 'reload' || navigation === 'back_forward') saved = place;
  } catch { /* this window has no saved place */ }
  history.scrollRestoration = 'manual';
  let last = saved, measuredY;
  const write = place => {
    last = place;
    try {
      if (place) sessionStorage.setItem(key, JSON.stringify(place));
      else sessionStorage.removeItem(key);
    } catch { /* private storage can be unavailable */ }
  };
  const rememberCenter = (hiding = false) => {
    const { root, inspectingKept, returning } = singleDossier;
    if (!root && (returning || !singleDossierStarted)) return;
    // Close or a swipe can leave the old center in the layout while
    // the receipt is in flight. A different Dock choice is still valid.
    const leaving = root === singleDossier.putAwayRoot;
    // In-place moves retire the app before pagehide. The outgoing root
    // still belongs to this run, but its layout is no longer authoritative.
    if (!root || inspectingKept || leaving) return write(null);
    // At unload the header can already be shorter. Keep the line the reader
    // saw on the last scroll if the same center is still at that position.
    const same = last?.single && last.root === root;
    if (hiding && same && measuredY === window.scrollY && measuredY > 0 && !atFeedStart()) return;
    const measured = !retired && singleDossierPlace();
    if (!measured && same) return;
    measuredY = window.scrollY;
    write({ single: true, root, ...measured });
  };
  const remember = () => {
    if (retired || topicUnavailable || topic?.id !== topicId) return;
    if (stackFeed?.singleDossierWorkflow?.defer('place', remember)) return;
    if (singleDossier?.enabled) return rememberCenter();
    if (atFeedStart()) return write({ atTop: true });
    const section = [...$('messages').querySelectorAll(':scope > .reply-stack')].find(inView);
    if (section) write({ root: section.dataset.stack, offset: section.getBoundingClientRect().top });
  };
  window.addEventListener('scroll', remember, { passive: true });
  window.addEventListener('pagehide', () => {
    if (singleDossier?.enabled && !topicUnavailable && topic?.id === topicId) rememberCenter(true);
    else remember();
    window.removeEventListener('scroll', remember);
  }, { once: true });
  return saved;
}
function listPage(kind, more = false) {
  if (authorityReviewPending()) {
    blockingStatus('The runtime changed. Review your saved writing before reloading this page.');
    return Promise.resolve();
  }
  if (listLoads.has(kind)) return listLoads.get(kind);
  const accessEpoch = listAccessEpoch, mayPaint = !topicUnavailable;
  const currentTopic = topic, currentViews = views, generation = registry.generation;
  const windowEpoch = views.windowEpoch, windowRequest = windowReadSerial, windowReadStart = views.windowKnowledge;
  const outcome = { topic: currentTopic, views: currentViews, generation, accessEpoch, applied: false, rowsAdded: 0, cursorAdvanced: false };
  const cursor = kind === 'messages' ? views.olderCursor : views.memoryCursor;
  if (more && cursor === null) return Promise.resolve();
  const foreground = registry.cleanup.foreground();
  const args = kind === 'messages' ? { topic_id: topic.id, audience: 'all', direction: 'before', limit: 30 }
    : { owner_scope: views.scope, limit: 20 };
  if (more) args.cursor = cursor;
  const run = foreground.read(options => api.view(kind === 'messages' ? 'topic_messages' : 'memory_items', args, options)).then(page => {
    checkedView(page, bootstrap.instance_id);
    if (!mayPaint || accessEpoch !== listAccessEpoch || authorityReviewPending() || retired || registry.disposed ||
        topic !== currentTopic || views !== currentViews || generation !== registry.generation || more && windowRequest !== windowReadSerial) return outcome;
    if (kind === 'messages') {
      // Measure only this synchronous application, not another load that
      // advanced the same frontier while this request was in flight.
      const beforeRows = views.messages.size, beforeCursor = views.olderCursor;
      const moved = more && cursor !== views.olderCursor;
      const applied = views.messagesPage(page, { initial: !more, cursor, anchored: moved, contiguous: more,
        windowEpoch: more ? views.windowEpoch : windowEpoch, windowReadStart });
      if (applied && moved) views.olderCursor = page.next_cursor === null || views.olderCursor === null ? null : Math.min(views.olderCursor, page.next_cursor);
      return { ...outcome, applied, rowsAdded: applied ? views.messages.size - beforeRows : 0,
        cursorAdvanced: applied && beforeCursor !== null && (views.olderCursor === null || views.olderCursor < beforeCursor) };
    }
    else views.memoryPage(page, { initial: !more, cursor });
  }).finally(() => { foreground.release(); listLoads.delete(kind); });
  listLoads.set(kind, run); return run;
}
async function loadOlderMessages() {
  const currentTopic = topic, currentViews = views, generation = registry.generation, accessEpoch = listAccessEpoch;
  fillFrom($('messages'));
  const outcome = await listPage('messages', true);
  if (outcome?.applied && (outcome.rowsAdded > 0 || outcome.cursorAdvanced) &&
      outcome.topic === currentTopic && outcome.views === currentViews && outcome.generation === generation && outcome.accessEpoch === accessEpoch &&
      topic === currentTopic && views === currentViews && registry.generation === generation && listAccessEpoch === accessEpoch &&
      !registry.disposed && !retired && !topicUnavailable && !authorityReviewPending()) releaseTopArrivals();
}
// Older pages, one after another, until the message wanted() names ({id},
// or none) is loaded or no older page is left; its entry, or null. A read
// that moves nothing on (a refusal, or a review pending) ends it.
async function loadUntil(wanted) {
  const loaded = () => messageEntries.get(wanted()?.id) ?? null;
  while (wanted() && !loaded() && views.olderCursor !== null) {
    const before = views.olderCursor, shared = listLoads.has('messages');
    await listPage('messages', true);
    if (!shared && views.olderCursor === before) break;
  }
  return loaded();
}
// The New line's "More new below": the line's message read in; then it takes
// the focus, with the line in its place below it.
async function loadToUnread() {
  return landUnreadMessage(views.line);
}
// What a topic's unread count leads to (item 613, docs/attention.md): the
// oldest message still unread for the reader, as Core finds it by the rule
// the count keeps, read in however far back it is, and on to its dossier's
// first message (its stack_position's root), so the dossier is drawn whole
// rather than from the message. Show the target whole and focus it, keeping
// the dossier closed when it is already closed. In an open dossier, expand
// as far as the target. Reading the card there settles its unread count.
let unreadLanding = 0, unreadLandingBusy = false;
// Both explicit ways to read the oldest unread message earn the same view
// and the same revision-fenced mark clear. Capture before any page loads:
// another device renewing the mark while they run must keep its newer mark.
async function landUnreadMessage(wanted, { root: dossier = null, still = () => true } = {}) {
  const request = ++unreadLanding, act = wanted && marks.capture(wanted.id);
  const accessEpoch = listAccessEpoch, generation = registry.generation, landing = landingSerial;
  const current = () => request === unreadLanding && !registry.disposed && !retired && !topicUnavailable &&
    accessEpoch === listAccessEpoch && generation === registry.generation && landing === landingSerial && still();
  // Pagination can briefly put another unread card on screen on the way to
  // this one. Those transient positions are not a person's reading place.
  unreadLandingBusy = true;
  try {
    if (views.directMessages && current()) {
      personPage.show('messages');
      if (!wanted) return views.directMessages.show();
      if (!await views.directMessages.jump(wanted.id, current) || !current()) return;
      const card = messageEntries.get(wanted.id);
      if (card) marks.read(act, () => current() && card.isConnected && document.activeElement === card && onScreen(card));
      return true;
    }
    if (!wanted) return;
    const id = wanted.id;
    const inDossier = () => !dossier || views.messages.get(id)?.stack_position?.root_id === dossier;
    let card;
    const landWindow = messageWindows && (async () => {
      const restoring = messageWindows.restoreForLanding(id);
      if (restoring) await restoring;
      if (!current() || !inDossier()) return false;
      card = landOn(id, { windowOnly: true });
      return Boolean(card);
    });
    if (views.dossierPaging) {
      const root = dossier ?? await dossierRootForMessage(wanted.id);
      if (!current() || !await landAtDossierHeader(root, null, id, { current, reveal: Boolean(dossier), landWindow })) return;
    } else {
      const found = await loadUntil(() => wanted);
      if (!current() || !found) return;
      const root = views.messages.get(id)?.stack_position?.root_id ?? null;
      if (root) await loadUntil(() => ({ id: root }));
      if (landWindow) await landWindow();
    }
    if (!current() || !inDossier()) return;
    const inWindow = Boolean(card);
    card ??= landOn(id, { full: true, open: true });
    if (!card) return;
    card.focus({ preventScroll: true });
    if (inWindow) lightWaitingCard(card);
    marks.read(act, () => current() && inDossier() && card.isConnected && document.activeElement === card && onScreen(card));
    if (dossier) openDossiers?.setCurrent(dossier);
    return true;
  } finally {
    if (request === unreadLanding) { unreadLandingBusy = false; if (!registry.disposed) noteRead(); }
  }
}
// Where the oldest unread message is, read again after each commit: reading,
// marks and replies move it without changing the topic. During a visit the
// line follows it only to show more unread; placed afresh (the person's
// explicit Mark read) it goes wherever it is. Settles
// true when it was read, false when it was not, as the marks do.
function loadUnread(openingTrigger, windows) {
  if (!views || topicUnavailable) return Promise.resolve(true);
  if (authorityReviewPending()) return Promise.resolve(false);
  const source = views, paging = source.dossierPaging, accessEpoch = listAccessEpoch;
  const current = () => source === views && accessEpoch === listAccessEpoch && !topicUnavailable && !authorityReviewPending();
  // The same unread read also certifies any counted arrival below its
  // oldest unread sequence. Hold only identities present before it began.
  const offered = [...newBelow.keys()].map(id => source.messages.get(id)).filter(Boolean);
  let answer;
  return source.readUnread(async (name, args) => {
    answer = checkedView(await registry.cleanup.list(options =>
      api.view(name, paging ? { ...args, agent_attention: true } : args, { ...options, openingTrigger })), bootstrap.instance_id);
    return answer;
  }, current).then(async done => {
    if (done) {
      if (offered.length && current() && answer.commit_seq === source.unreadAt) {
        const oldest = source.oldestUnread?.seq ?? Infinity;
        const byAuthor = answer.agent_attention?.unread_by_author;
        let changed = false;
        for (const item of offered) {
          const latest = source.messages.get(item.id);
          // A feed sighting already owns its one-second dwell. Use the
          // established frontier or the confirmed count for this author.
          if (newBelow.get(item.id) === null && latest && revisionOf(latest) === revisionOf(item) &&
              (latest.seq < oldest || byAuthor && !Object.hasOwn(byAuthor, latest.author_id))) {
            changed = newBelow.delete(item.id) || changed;
          }
        }
        if (changed) paintNewBelow();
      }
      if (!openDossiers?.archiveReadingCurrent(answer, openingTrigger, windows)) openDossiers?.invalidate();
      if (paging && current()) paintAgentAttention(answer.agent_attention, paging, answer.commit_seq);
      await stackFeed?.shelf?.trash?.refreshUnread();
    }
    return done;
  }).catch(() => false);
}
function retainRevisionTargets(presentation = registry?.current) {
  const source = presentation?.source;
  views.retain(source?.source_ref.kind === 'memory' ? source.source_ref.id : null, views.openingItem);
  if (source?.source_ref.kind === 'memory') views.revisions.observe(source.source_ref.id, source.current_revision);
}
function revisionOffer(presentation) {
  if (!views || !registry?.isCurrent(presentation) || presentation.sourceUnavailable || presentation.availabilityUnconfirmed) return null;
  retainRevisionTargets(presentation);
  const ref = presentation.source.source_ref, revision = views.revisions.offer(ref, presentation.source.current_revision);
  if (revision === null) return null;
  const editor = presentation.editors.reply, key = editor.key;
  return { revision, open: () => {
    if (registry.isCurrent(presentation) && presentation.editors.reply === editor && editor.key === key &&
        !presentation.sourceUnavailable && !presentation.availabilityUnconfirmed) return openSource({ ...ref, revision }, presentation.opener);
  } };
}
function clearConnectionRows(ids) {
  pageToasts?.dispose();
  api?.readNotices?.dispose();
  releaseToasts?.updates('');
  releaseToasts?.warning('opening', null);
  for (const id of ['app-status', 'topic-navigation-status']) {
    const line = ids.get(id);
    if (line) { connectionRow(line, null); releaseToasts?.warning(line, null); }
  }
}
function placeUpdateStatus(dialog) {
  const notice = $('updates-status'), inReader = dialog.open && dialog.matches(':modal');
  const home = inReader ? $('reader-updates') : $('page-notices');
  if (notice.parentElement !== home) home.insertBefore(notice, inReader ? null : $('topic-navigation-status'));
  api?.commandChecks?.place(home);
  repaintChoiceNotices(document);
  releaseToasts?.place();
}
function paintUpdateNotice() {
  const state = updateState ?? { kind: 'current', message: '' };
  const notice = $('updates-status');
  const lagging = updatesLagging && ['current', 'defer', 'retry'].includes(state.kind);
  const connection = lagging ? 'Still catching up' : state.kind === 'reconnect' ? 'Reconnecting to Theseus'
    : state.kind === 'retry' && state.message !== '' ? 'Updates delayed' : '';
  releaseToasts?.updates(connection, () => $('updates-retry').onclick());
  const local = !connection && !['current', 'defer', 'retry'].includes(state.kind);
  const words = state.kind === 'authority' ? 'The runtime changed. Review your saved writing before reconnecting. '
    : state.kind === 'forbidden' ? 'This topic is unavailable. Your private writing is kept. '
    : local ? state.message + ' ' : '';
  const message = $('updates-message');
  if (message.textContent !== words) message.textContent = words;
  const retry = state.kind === 'authority' ? 'Review saved writing' : 'Retry updates';
  if ($('updates-retry').textContent !== retry) $('updates-retry').textContent = retry;
  $('updates-retry').hidden = !local || state.kind === 'manual';
  showLineVisibility(notice, local);
}
function updateStatus(state) {
  // A stopped reader cannot service a sheet. Uncover the page's recovery action.
  if (state.kind === 'authority' || (freshness?.stopped && forYouWindow?.sheet?.open)) fenceForYou();
  if (state.kind === 'authority') {
    imageWindows?.clear(); notebookWindows?.clear();
    closeWindowAgentCard();
    stackFeed?.cancelArchiveFlights();
    if (reader?.pendingSource) { registry.cancelOpen(); reader.finishClose(); }
    ++listAccessEpoch; dossierHeads?.invalidate(); views?.resetStars(); openDossiers?.clear();
  }
  updateState = state;
  paintUpdateNotice();
  // Updates that ran again may be retried after a later refusal.
  if (state.kind === 'current') {
    reconnectRetried = null;
    paintPhoneForYou();
    if (forYouWindow?.fenced) forYouWindow.refresh();
  }
  if (state.kind === 'reconnect') run(reconnect);
}
async function checkAvailability(read, current, topicDenied = true) {
  if (reader?.pendingSource) { registry.cancelOpen(); reader.finishClose(); }
  dossierHeads?.invalidate();
  views.resetStars();
  if (topicDenied) {
    closeWindowAgentCard();
    const warning = $('outside-topic-warning');
    if (warning) {
      warning.hidden = true;
      warning.replaceChildren();
      delete warning.warningKey;
    }
    closeTopicAgents(false, { force: true });
    closeTopicKnowledge(true);
    wikiFiling?.close();
    dossierLift?.close();
    desktopTopicBar?.setAvailable(false);
    topicUnavailable = true; ++listAccessEpoch;
    topicPins?.dispose(); topicPins = null;
    singleDossier?.wheelhouse?.clear();
    imageWindows?.clear(); notebookWindows?.clear(); fenceForYou();
    topicSharedLinks?.refresh({ clear: true });
    dossierHeads?.invalidate();
    openDossiers?.clear();
    drawFeed(false);
    // Nor the pictures of its messages (card-images.mjs).
    clearPendingSends($('messages')); dropCardDocuments(); dropCardImages($('messages'));
    $('topic-title').textContent = 'Topic unavailable'; $('topic-description').textContent = '';
    // No settings for a topic the reader cannot see.
    $('topic-menu').hidden = $('outcome-menu').hidden = true; settings?.close(false);
    conversationMenu?.close(false);
    outcomeTitle?.paint(null, false);
    paintMarks();
    // The rails hide what they show of it too.
    shell.topicChanged();
    for (const session of registry.sessions.values()) {
      if (session.editor.context.kind === 'reply' && session.editor.context.topicId === topic.id) {
        session.editor.unavailable = true; registry.cancelSave(session.editor); changed(session.editor);
      }
    }
  }
  const results = await Promise.allSettled([
    checkInlineAvailability(read, current), checkSourceAvailability(read, current, topicDenied), checkCardAvailability(read, current),
  ]);
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
}
async function checkCardAvailability(read, current) {
  const queue = [...registry.cards.values()];
  // A scoped access check, bounded like initial saved-reply restoration.
  const worker = async () => { while (queue.length && current() && !registry.disposed) await registry.refreshCard(queue.shift(), read, current); };
  try { await Promise.allSettled([worker(), worker()]).then(results => {
    const failed = results.find(result => result.status === 'rejected'); if (failed) throw failed.reason;
  }); }
  finally { if (!current()) freshness?.invalidate('availability', 0, true); }
}
async function retryCard(p) {
  if (!p || p.availabilityChecking || p.editors.reply.authorityRecovery) return;
  const foreground = registry.cleanup.foreground(), current = () => !registry.disposed && registry.cards.get(p.source.source_ref.id) === p;
  try {
    await registry.refreshCard(p, async (name, args) => checkedView(await foreground.read(options => api.view(name, args, options)), bootstrap.instance_id), current);
    if (current()) cardReplies.surface(p)?.notice('');
  } catch (error) {
    if (current()) {
      const failure = readFailure(error);
      if (failure.kind === 'authority') { await registry.parkAuthority(bindingOf(bootstrap), failure.code); updateStatus(failure); }
      cardReplies.surface(p)?.notice(['Could not confirm reply access. Your writing is kept.', error]);
    }
  } finally { foreground.release(); }
}
async function checkInlineAvailability(read, current) {
  const p = registry.inline;
  if (!p) return;
  const editor = p.editors.reply, serial = ++inlineAvailabilitySerial;
  const sameInline = () => serial === inlineAvailabilitySerial && !registry.disposed && registry.inline === p && registry.sessions.get(editor.key)?.editor === editor;
  const owns = () => sameInline() && current();
  p.availabilityChecking = true; p.availabilityUnconfirmed = true;
  editor.unavailable = true; registry.cancelSave(editor); inline.paintStatus();
  try {
    const results = await Promise.allSettled([
      read('topic', { topic_id: p.topic.id }),
      read('editor_state', { source_ref: editor.context.sourceRef, topic_id: p.topic.id }),
    ]);
    if (!owns()) return;
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    const [answer, state] = results.map(result => result.value);
    if (answer.topic?.id !== p.topic.id) throw Error('The topic identity could not be confirmed.');
    registry.validateState(state, editor.context.sourceRef, p.topic.id);
    p.availabilityUnconfirmed = false; p.destinationAvailable = state.source_available && state.destination_available;
    editor.unavailable = !p.destinationAvailable;
    if (!editor.unavailable && editor.dirty && !editor.authorityRecovery && !editor.conflict) registry.schedule(editor);
  } catch (error) {
    if (owns() && readFailure(error).kind === 'forbidden') p.availabilityUnconfirmed = false;
    throw error;
  } finally {
    if (sameInline()) {
      p.availabilityChecking = false;
      // Cancellation cannot confirm access. It can release this check's UI
      // and leave one recheck in the existing, epoch-fenced freshness queue.
      if (!current()) freshness?.invalidate('availability', 0, true);
      inline.paintStatus();
    }
  }
}
async function initializeInlineComposer(openingState = null, timing = null, retry = retryInline) {
  try { await registry.initializeInline(topic, openingState, timing, { deferDiscovery: true }); }
  // The failed composer shows: writing registered before the failure has its button there.
  // A composer that met no Theseus is retried once the page reaches it, as Retry composer would.
  catch (error) { inline.fail(error); paintSubmittedWriting(); owe(error, 'composer', retry); return; }
}
async function retryInline() {
  const p = registry.inline;
  if (!p) return initializeInlineComposer();
  if (p.availabilityChecking || p.editors.reply.authorityRecovery) return;
  const editor = p.editors.reply;
  if (editor.openingRecovery === 'retry') return recoverInlineVersions(p);
  const foreground = registry.cleanup.foreground();
  const current = () => !registry.disposed && registry.inline === p && registry.sessions.get(editor.key)?.editor === editor;
  try {
    await checkInlineAvailability(async (name, args) => checkedView(await foreground.read(options => api.view(name, args, options)), bootstrap.instance_id), current);
    if (current()) inline.notice('');
  } catch (error) {
    if (current()) {
      const failure = readFailure(error);
      if (failure.kind === 'authority') { await registry.parkAuthority(bindingOf(bootstrap), failure.code); updateStatus(failure); }
      inline.notice(['Could not confirm topic access. Your writing is kept.', error]);
    }
  } finally { foreground.release(); }
}
async function checkSourceAvailability(read, current, topicDenied) {
  let p = registry.current;
  if (!p) return;
  const sourcePresentation = p, serial = ++availabilitySerial;
  const wasUnavailable = p.sourceUnavailable;
  p.availabilityChecking = true; p.accessMessage = '';
  if (topicDenied) p.topicUpdatesPaused = true;
  p.availabilityUnconfirmed = true; p.destinationAvailable = false;
  p.editors.reply.unavailable = true; registry.cancelSave(p.editors.reply);
  p.editors.note.unavailable = true; registry.cancelSave(p.editors.note); reader.paintStatus();
  const sameSource = () => serial === availabilitySerial && registry.isSourceCurrent(sourcePresentation);
  const owns = () => current() && sameSource();
  try {
  let source;
  try { source = await read('source', p.source.source_ref); }
  catch (error) {
    if (readFailure(error).kind !== 'forbidden') throw error;
    if (!owns()) return;
    p = registry.current;
    p.sourceUnavailable = true; p.availabilityUnconfirmed = false;
    p.source.body = ''; p.source.attachments = []; p.source.title = 'Source unavailable'; p.editors.note.unavailable = true;
    revokeMedia(); reader.hideUnavailableSource(); return;
  }
  if (!owns()) return;
  p = registry.current;
  if (source?.source_ref?.kind !== p.source.source_ref.kind || source.source_ref.id !== p.source.source_ref.id ||
      source.source_ref.revision !== p.source.source_ref.revision) throw Error('The available source identity changed.');
  const state = await read('editor_state', { source_ref: p.source.source_ref, topic_id: topic.id });
  if (!owns()) return;
  p = registry.current;
  registry.validateState(state, p.source.source_ref, topic.id);
  p.availabilityUnconfirmed = false;
  if (!state.source_available) {
    p.sourceUnavailable = true; p.source.body = ''; p.source.attachments = []; p.source.title = 'Source unavailable'; revokeMedia(); reader.hideUnavailableSource();
  } else if (wasUnavailable) {
    Object.assign(p.source, source); p.sourceUnavailable = false;
    reader.drawSource(source.body); sourceAttachments(p);
    reader.paintTitle(source); reader.paintOrigin(source);
  }
  p.destinationAvailable = state.destination_available;
  p.editors.reply.unavailable = !state.source_available || !state.destination_available;
  p.editors.note.unavailable = !state.source_available;
  reader.paintStatus();
  } finally {
    // The check is over even when an open was under way as it ended, so Retry
    // access is never left waiting on it.
    if (serial === availabilitySerial) {
      sourcePresentation.availabilityChecking = false;
      if (registry.current?.source === sourcePresentation.source) registry.current.availabilityChecking = false;
    }
    if (sameSource()) { reader.paintStatus(); paintReaderMark(); }
  }
}
async function retrySource() {
  const p = registry.current;
  if (!p || p.availabilityChecking || p.editors.reply.authorityRecovery) return;
  const current = () => registry.isSourceCurrent(p);
  try {
    await checkSourceAvailability(async (name, args) => checkedView(await foregroundRead(registry.cleanup, options => api.view(name, args, options), current), bootstrap.instance_id), current, false);
  } catch (error) {
    if (current()) {
      const failure = readFailure(error);
      if (failure.kind === 'authority') { await registry.parkAuthority(bindingOf(bootstrap), failure.code); updateStatus(failure); }
      if (failedRefresh(error) || failure.unreached) reader.notice(error);
      else registry.current.accessMessage = 'Could not confirm source access. Your private writing is kept. ' + failure.message;
    }
  } finally {
    if (current()) {
      reader.paintStatus();
      const failed = registry.current.sourceUnavailable || registry.current.availabilityUnconfirmed;
      // Writing begun while access was checked keeps the focus.
      if ([null, document.body, $('retry-source')].includes(document.activeElement)) (failed ? $('retry-source') : $('source-body')).focus({ preventScroll: true });
    }
  }
}
function paintTopicWorkspaceName(workspace) {
  if (workspace) here.title = workspace.title;
  paintWorkspaceName($('workspace-name'), here.title, here.conversation, workspace?.id, openDestination);
}
function enableFreshness(checkpoint, actorCheckpoint = null, beforeOpening = null) {
  if (!checkpoint) {
    shell.fileChangesGap?.();
    updateStatus({ kind: 'manual', message: 'Automatic updates need the updated server. Reload this page to see newer messages.' });
    return;
  }
  // A direct participant can join or leave the team without losing the topic.
  // Polling and resync must check Conversation access even when Live is down.
  const showsOutcome = () => here?.workspaceId && !here.conversation;
  const workspaceKeys = version => personPage ? [] : [
    ...(showsOutcome() ? [{ key: 'topic_workspace', version }] : []),
    { key: 'workspace_members', version },
  ];
  const refreshKeys = () => [...views.refreshKeys(), { key: 'actors', version: 0 }, ...workspaceKeys(0),
    { key: 'dossier_draft', version: 0 }, ...(singleDossier?.workflow ? [{ key: 'dossier_view', version: 0 }] : []),
    ...(topicKnowledge ? [{ key: 'knowledge', version: 0 }] : [])];
  const fileCheckpoint = shell.startFileChanges?.(actorCheckpoint) ?? actorCheckpoint;
  freshness = new Freshness({ api, bootstrap, topicId: topic.id, checkpoint, topicKnowledge: true,
    actorCheckpoint: fileCheckpoint, actorTarget: actorCheckpoint?.after_seq ?? 0,
    fileChange: (id, seq) => {
      shell.filesChanged(id, seq);
      if (id === topic.id) topicSharedLinks?.refresh();
      topicKnowledge?.activeDiscussions?.refreshFilesFrom(id);
      if (topicKnowledge?.wikiFrame?.documents?.visible()) freshness.invalidate('wiki_documents', seq);
      if (topicKnowledge?.wikiFrame?.pagePhotos) freshness.invalidate('wiki_photos', seq);
    },
    messageChange: (id, seq) => shell.messageEdited(id, seq),
    fileWorkspaceChange: (id, seq) => {
      shell.fileWorkspaceChanged(id, seq);
      if (topicKnowledge?.wikiFrame?.documents?.visible()) freshness.invalidate('wiki_documents', seq);
      if (topicKnowledge?.wikiFrame?.pagePhotos) freshness.invalidate('wiki_photos', seq);
    },
    tagChange: (topics, workspaces) => {
      if (topics.has(topic?.id) || workspaces.has(topic?.workspace_id)) stackFeed?.shelf?.refresh();
    },
    actorRead: cursor => shell.fileChangesRead(cursor),
    actorChanges: items => {
      // Edits, retractions, moves and personal marks come through the reader's
      // checkpoint, independently of changes to the topic itself.
      // A Notebook page doesn't have a message card or a yours key.
      // Re-read only the open Reader, including on a peer's first save.
      const source = registry.current?.source?.source_ref;
      if (source && source.kind !== 'message' && items.some(item => ['draft', 'note'].includes(item.resource_kind)))
        freshness.invalidate('reader_writing', 0, true);
      if (topicPins) for (const item of items) topicPins.changed(item);
      if (here?.conversation && singleDossier?.wheelhouse?.visit?.feed)
        singleDossier.wheelhouse.outcomeActorChanges(items);
      refreshRunReplies(document, items);
      if (singleDossier?.workflow) for (const item of items) {
        if (item.resource_kind === 'steady_dossier_order' && item.resource_id === bootstrap.actor &&
            item.version > (singleDossier.preference?.revision ?? -1)) freshness.invalidate('dossier_view', item.version);
      }
      messageWindows?.cross?.changed(items);
      const discussions = topicKnowledge?.activeDiscussions;
      const discussionChange = items.some(item =>
        ['delivery', 'whisper', 'withdrawal', 'removal'].includes(item.resource_kind));
      if (discussionChange || items.some(item => discussions?.affects(item))) {
        if (topicKnowledge) freshness.invalidate('wiki_discussions', 0, true);
      }
      // A linked Wiki page's reply can be delivered in another topic. Its
      // personal arrival also refreshes the Knowledge tab when it is closed.
      if (discussionChange && (topicKnowledge || views?.dossierPaging?.counts?.knowledge_unread ||
          items.some(item => item.resource_kind === 'delivery' && item.version === 1))) refreshDossierCounts();
      const linked = items.filter(item => item.resource_kind === 'workspace' ||
        item.resource_kind === 'linked_knowledge' && item.resource_id === topic?.workspace_id);
      if (!linked.length) return;
      if (topicKnowledge) {
        topicKnowledge.invalidated = true;
        freshness.invalidate('knowledge', linked.at(-1).seq);
      } else desktopTopicBar?.setKnowledgeCount(null);
    },
    changeGap: () => {
      topicPins?.changed();
      refreshRunReplies(document);
      shell.fileChangesGap();
      if (singleDossier?.workflow) freshness.invalidate('dossier_view', 0, true);
      topicSharedLinks?.refresh({ clear: true });
    },
    read: operation => registry.cleanup.read(operation), binding: () => ({ ...bootstrap, authority: registry.runtime.current }),
    keys: item => {
      if (item.resource_kind === 'topic_pulse' || item.resource_kind === 'topic_pulse_refresh' || item.resource_kind === 'topic_pulse_cadence')
        return [{ key: 'wheelhouse', version: item.seq }];
      topicPins?.changed(item);
      if (item.resource_kind === 'topic_knowledge') {
        if (topicKnowledge) {
          topicKnowledge.invalidated = true;
          return [{ key: 'knowledge', version: item.seq }];
        }
        desktopTopicBar?.setKnowledgeCount(null);
        return [];
      }
      if (item.resource_kind === 'topic_knowledge_uses') {
        return topicKnowledge?.cardId ? [{ key: 'knowledge_card', version: item.seq }] : [];
      }
      return [
        ...(item.resource_kind === 'workspace' ? workspaceKeys(item.version) : []),
        ...(item.resource_kind === 'topic' && topicKnowledge
          ? [{ key: 'wiki_discussions', version: item.seq }] : []),
        ...views.keys(item),
      ];
    }, refreshKeys, status: updateStatus, lagStatus: lagging => {
      updatesLagging = lagging;
      paintUpdateNotice();
    }, live,
    authorityLost: (binding, failure) => {
      shell.fileChangesGap();
      return registry.parkAuthority(binding, failure.code);
    }, denied: checkAvailability,
    rebuild: async (_read, current) => { if (current()) for (const item of refreshKeys()) freshness.invalidate(item.key, item.version, true); },
    refresh: async (key, version, read, current, actsVersion) => {
      if (key === 'wheelhouse') { singleDossier?.wheelhouse?.refresh(); return true; }
      if (key === 'dossier_view') {
        const answer = checkedView(await read('capabilities', {}), bootstrap.instance_id);
        if (!current() || !canReadOpenDossiers() || (answer.steady_dossier_order?.revision ?? -1) < version)
          return false;
        singleDossier.learn(answer.steady_dossier_order);
        return true;
      }
      if (key === 'knowledge') { await topicKnowledge?.reread(read); return true; }
      if (key === 'knowledge_card') { await topicKnowledge?.rereadCard(read); return true; }
      if (key === 'wiki_discussions') { await topicKnowledge?.refreshDiscussions(read); return true; }
      if (key === 'wiki_documents') { await topicKnowledge?.wikiFrame?.documents?.read(read); return true; }
      if (key === 'wiki_photos') { await topicKnowledge?.wikiFrame?.pagePhotos?.read(read, current); return true; }
      if (key === 'actors') {
        if (version > 0) {
          // An actor change can affect the enabled roster without a team or topic edit.
          freshness.invalidate('workspace_members', 0, true);
          freshness.invalidate('topic', 0, true);
        }
        await refreshDirectory(true); return current();
      }
      if (key === 'topic_workspace') {
        let workspace;
        try {
          workspace = checkedView(await read('workspace', { workspace_id: here.workspaceId }), bootstrap.instance_id).workspace;
        } catch (error) {
          if (readFailure(error).kind !== 'forbidden') throw error;
        }
        if (!current() || topicUnavailable) return true;
        here.nameRefreshed = true;
        paintTopicWorkspaceName(workspace);
        return true;
      }
      if (key === 'workspace_members') {
        const team = await refreshMembers({ view: read }, current);
        if (team && current()) await topicKnowledge?.rereadNotePeople();
        return team;
      }
      if (key === 'reader_writing') {
        const source = registry.current?.source?.source_ref;
        if (!source || source.kind === 'message') return true;
        const result = await registry.refreshSharedReply(source.id, read, current);
        if ((result?.updated || result?.retired) && current() && registry.current === result.presentation) {
          reader.drawEditor(); reader.paintStatus(); reader.paintImages();
        }
        return result !== false;
      }
      if (key === 'dossier_draft') {
        const result = await registry.refreshSharedReply(topic.id, read, current, true);
        if ((result?.updated || result?.retired) && current() && inline?.presentation === result.presentation) {
          inline.drawEditor(); inline.paintRecipients(); inline.paintStatus();
        }
        return result !== false;
      }
      if (actsVersion && stackFeed?.singleDossierWorkflow?.flight) {
        await stackFeed.singleDossierWorkflow.flight;
        if (!current()) return false;
      }
      if ((key === 'topic' || key === 'acts') && !openDossiers?.archivedChange(topic.id, actsVersion) ||
          key === 'dossier_move' && version > 0 ||
          /^(whisper|edit|removal|reaction|question|withdrawal):/.test(key)) openDossiers?.invalidate();
      if (key === 'topic_links') { topicSharedLinks?.refresh(); return true; }
      if (key === 'availability') { await checkAvailability(read, current, false); return true; }
      if (key === 'starred') return views.readStarred(read, () => current() && !topicUnavailable && !authorityReviewPending());
      if (key === 'acts' || key === 'topic') views.resetStars();
      if (/^(withdrawal|removal):/.test(key))
        topicSharedLinks?.sourceRemoved(key.slice(key.indexOf(':') + 1));
      // Actor changes can be the only signal for an Ask outside the loaded
      // Record. The message handlers below can return before refreshing acts.
      if (current() && /^(edit|question|withdrawal|removal):/.test(key))
        singleDossier?.wheelhouse?.messageChanged(key.slice(key.indexOf(':') + 1));
      if (key.startsWith('question:')) {
        const id = key.slice('question:'.length);
        const source = registry.current?.source;
        if (!views.messages.has(id) && !dossierHeads?.records.has(id) && source?.source_ref?.id !== id) return true;
        let answer;
        try { answer = checkedView(await read('source', { kind: 'message', id }), bootstrap.instance_id); }
        catch (error) {
          if (!current()) return false;
          // A removal or a membership change can overtake the question event.
          if ((error?.details?.error ?? error?.error ?? error)?.code === 'FORBIDDEN') return true;
          throw error;
        }
        if (!current()) return false;
        learnQuestionState({ message_id: id, question: answer.question });
        freshness.invalidate('acts', 0, true); return true;
      }
      if (key.startsWith('withdrawal:')) {
        const id = key.slice('withdrawal:'.length);
        const source = registry.current?.source;
        if (!views.messages.has(id) && !dossierHeads?.records.has(id) && source?.source_ref?.id !== id) {
          // An off-page reply can still supply a picture to a loaded cover.
          const messages = feedMessages();
          const fromSource = cover => cover?.hero?.message_id === id || cover?.payload?.message_id === id;
          const pictured = [...messages.values()].some(item =>
            fromSource(item.acts?.cover) || fromSource(item.stack_position?.cover));
          if (pictured) {
            questionStates?.learn(id, { state: 'withdrawn', waiting_on: [], may_resolve: false });
            freshness.invalidate('acts', 0, true);
          }
          if (learnWithdrawnReplyContext(id, messages) || pictured) stackMessages();
          return true;
        }
        let answer;
        try { answer = checkedView(await read('source', { kind: 'message', id }), bootstrap.instance_id); }
        catch (error) {
          if (!current()) return false;
          // Only this source is unreadable. The separate removal resource
          // learns its terminal act; availability still owns topic denial.
          if ((error?.details?.error ?? error?.error ?? error)?.code === 'FORBIDDEN') return true;
          throw error;
        }
        if (!current()) return false;
        if (!answer.withdrawal) throw Error('The question withdrawal has not arrived yet.');
        learnQuestionWithdrawal({ message_id: id, withdrawal: answer.withdrawal });
        freshness.invalidate('acts', 0, true); return true;
      }
      if (key.startsWith('removal:')) {
        const id = key.slice('removal:'.length);
        // The actor-scoped terminal event is enough to discard a no-longer
        // readable identity; no cache or delayed page can put it back.
        const removal = await readRemoval(read, id);
        if (!current()) return false;
        learnMessageRemoval({ message_id: id, removal });
        await topicKnowledge?.rereadNoteMentions(read, id);
        return true;
      }
      if (key.startsWith('edit:')) {
        const edited = await messageEdited(key, version, read, current);
        if (edited !== false && current()) await topicKnowledge?.rereadNoteMentions(read, key.slice('edit:'.length));
        return edited;
      }
      // The edit session of one of the person's messages moved (docs/message-edit.md): another device may have taken it.
      if (key.startsWith('edit_session:')) {
        if (!messageEdit?.writing) return true;
        if (messageEdit?.id === key.slice(13)) messageEdit.writing.sessionChanged(version); return true;
      }
      if (key !== 'neighbors') {
        const done = await views.refresh(key, version, read, current);
        if (current() && done !== false && (key === 'topic' || key === 'acts'))
          singleDossier?.wheelhouse?.refresh();
        const retiredRevision = views.topic?.retired_revision ?? 0;
        if (key === 'topic' && done !== false && current() && paintedRetiredRevision !== retiredRevision) {
          if (!await refreshHistoricalActors(read, current)) return false;
          paintedRetiredRevision = retiredRevision;
        }
        if (key.startsWith('yours:') && done !== false && current()) {
          if (stackFeed?.singleDossierWorkflow?.view.enabled) openDossiers?.invalidate();
          const result = await registry.refreshSharedReply(key.slice(6), read, current);
          if (result === false) return false;
          if ((result?.updated || result?.retired) && current()) {
            if (result.reader && registry.current === result.presentation && (result.updated || reader.mode === 'reply')) {
              reader.drawEditor(); reader.paintStatus(); reader.paintImages();
            } else if (!result.reader) cardReplies?.sharedSent(result.presentation, result.updated);
          }
        }
        if (key === 'dossier_move' && done !== false && current() && registry.current?.source?.source_ref?.kind === 'message') {
          const p = registry.current, source = checkedView(await read('source', p.source.source_ref), bootstrap.instance_id);
          if (current() && registry.current === p && !p.sourceUnavailable && !p.availabilityUnconfirmed) {
            // A move owns the location. Advancing the revision here would
            // make the edit refresh skip its still-undrawn words and images.
            const { topic_id, owner_scope, dossier } = source;
            Object.assign(p.source, { topic_id, owner_scope, dossier });
            paintReaderTitle();
          }
        }
        if (key === 'acts' && done !== false && current()) {
          await readReaderDossier(registry.current, read, current);
          if (current()) {
            const source = registry.current?.source;
            if (source?.source_ref?.kind === 'message') {
              const answer = checkedView(await read('source', source.source_ref), bootstrap.instance_id);
              if (current() && registry.current?.source === source) learnQuestionState({ message_id: source.source_ref.id, question: answer.question });
            }
            if (current()) paintReaderTitle();
          }
        }
        if (key === 'topic' && done !== false && current()) {
          await topicKnowledge?.rereadNoteMentions(read);
          const source = registry.current?.source;
          // Archival and legacy waits can change without an exact question act.
          // Read only the question in the open Reader, never unloaded history.
          if (source?.source_ref?.kind === 'message' && source.question) {
            const answer = checkedView(await read('source', source.source_ref), bootstrap.instance_id);
            if (current() && registry.current?.source === source) learnQuestionState({ message_id: source.source_ref.id, question: answer.question });
          }
        }
        return done;
      }
      const p = registry.current;
      if (!p || p.source.source_ref.kind !== 'message') return true;
      await readReaderDossier(p, read, current);
      if (!current() || !registry.isSourceCurrent(p)) return true;
      paintReaderTitle();
      p.neighbors = null; p.core = null;
      const result = await registry.neighbors(p, { read });
      if (!current() || !registry.isSourceCurrent(p) || !result) return true;
      takeNeighbors(registry.current, result); return true;
    } });
  registry.cleanup.foregroundListeners.add(() => freshness.interrupt());
  // Renames change the reader's outcome list key, not the topic version.
  // Read the full name even if the current row is folded, absent or truncated.
  const checkOutcomeName = () => {
    if (!live?.outcomes || !showsOutcome() || live.outcomes === here.outcomesKey) return;
    here.outcomesKey = live.outcomes;
    freshness.invalidate('topic_workspace', 0, true);
  };
  checkOutcomeName();
  // Each new commit asks for a pass; while the stream is down the timer resumes.
  // Back live, Topic settings asks Core about a save whose answer was lost.
  live?.listen(event => {
    if (event.state === 'live') topicState?.reconnected();
    if (refreshesContent(event)) {
      checkOutcomeName();
      topicPins?.workspaceChanged();
      if (topicKnowledge?.cardId && topicKnowledge.cardTopicId !== topic.id)
        freshness.invalidate('knowledge_card', 0, true);
      freshness.request({ contentChanged: true });
    }
    else if (event.state === 'down' || event.state === 'unavailable') freshness.schedule(freshness.delay ?? 500);
  });
  document.addEventListener('visibilitychange', () => freshness.setVisible(document.visibilityState === 'visible'));
  window.addEventListener('online', () => { if (document.visibilityState === 'visible') freshness.request(); topicState?.reconnected(); });
  views.resetStars();
  const composer = registry.inline?.editors.reply;
  if (composer?.visibleReply && registry.sessionFor(composer).sharedRefreshDue)
    freshness.invalidate('dossier_draft', 0, true);
  freshness.invalidate('dossier_move', 0);
  if (singleDossier?.workflow) freshness.invalidate('dossier_view', 0, true);
  // Startup checkpoints were read after bootstrap. An already connected
  // feed can confirm no content has changed between them and the listener.
  // A retained Files checkpoint can still owe older actor changes.
  const openingCurrent = live?.contentCurrentAt?.(beforeOpening) &&
    actorCheckpoint && fileCheckpoint?.after_seq === actorCheckpoint.after_seq;
  freshness.setVisible(document.visibilityState === 'visible', {
    changes: !openingCurrent, contentChanged: !openingCurrent && Boolean(live?.connected),
  });
}
// What could not be done for want of Theseus is done again once Theseus has
// answered since the attempt that failed began (api.mjs answeredSince): at
// once when it already has, as when the live feed came back while a read was
// out, or at the next answer of any kind. The attempt made again began after
// that answer, so if it fails too it waits for a newer one. Each is named, so
// the latest of one kind is the one done.
const owed = new Map();
const owe = (error, name, again) => { if (unreached(error)) { owed.set(name, { error, again }); settleOwed(); } };
function settleOwed() {
  for (const [name, { error, again }] of owed) if (answeredSince(error)) { owed.delete(name); run(again); }
}
const unheard = heard(settleOwed);
// The page reaches Theseus with the session it holds: a renewal, the session
// it has confirmed, or the live feed up again. Replies it did not take go on.
function reached() {
  if (api?.peopleChecking) return;
  registry?.resumeHeld();
  topicKnowledge?.activeDiscussions?.resume();
  for (const writer of retiringWikiWriters.keys()) void keepRetiringWikiWriter(writer);
}
// A restarted server (every deploy) refuses this page's session. The page
// reads the server's new one (session-renewal.mjs) when anything it asks is
// refused for its session (api.mjs refused), its live feed or its updates
// among them, and goes on in place: the writing, the lists and the Reader
// stay, the live feed opens again under the new session (a socket opened
// under the old one can still read live, half-open), waiting saves and held
// replies go out, and stopped updates resume once.
let renewal = null, reconnectRetried = null, checkPeopleIdentity = null;
let peopleAdminPage = null, stopPeopleAdminSessionCheck = null;
const peopleWriting = method => Promise.all([registry, outcomePencil?.registry].map(current => current?.[method]()));
async function pausePeopleSession(reason) {
  if (!bootstrap?.person || retired) return;
  const first = !api.signedOut;
  api.signedOut = true;
  resolveIdsWith(null);
  api.readNotices?.dispose();
  closeOutsideInvite();
  imageWindows?.clear(); notebookWindows?.clear(); fenceForYou();
  if (reader?.pendingSource) reader.finishClose();
  closeSettingsPeople();
  deviceSettings.signedOut();
  // A signed-out answer during an identity check cannot confirm the prior writer.
  showPeopleSignedOut(document, api.peopleChecking ? 'other-person' : reason,
    () => peopleWriting('keepPeopleWriting'), location);
  shell.pausePeopleMoves();
  delete document.body.dataset.peopleChecking;
  api.peopleChecking = false;
  if (first) {
    releaseToasts?.dispose();
    live?.stop();
    freshness?.dispose();
  }
  await peopleWriting('parkPeopleWriting');
}
async function reconnect() {
  if (api?.signedOut || api?.peopleChecking) return false;
  const result = await renewal?.renew();
  if (!result || api?.signedOut || api?.peopleChecking) return false;
  await resumeSession(result);
  return true;
}
let resumedToken;
async function resumeSession(result) {
  reached();
  if (shell.reloadHiddenBuild()) return;
  if (forYouWindow?.fenced) forYouWindow.refresh();
  if (result === 'renewed' && resumedToken !== api.token) {
    resumedToken = api.token;
    live?.reopen(); attention?.refresh();
    for (const { editor } of registry?.sessions.values() ?? []) {
      if (editor.dirty && !editor.authorityRecovery && !editor.conflict && !editor.unavailable) registry.schedule(editor);
    }
    // Access a check could not confirm while the session was refused is checked again.
    if (registry?.current?.availabilityUnconfirmed || registry?.inline?.availabilityUnconfirmed || [...registry.cards.values()].some(p => p.availabilityUnconfirmed)) { freshness?.invalidate('availability', 0, true); freshness?.request(); }
  }
  if (updateState?.kind === 'reconnect' && reconnectRetried !== api.token) {
    reconnectRetried = api.token; await freshness?.request({ refresh: true, retry: true });
  }
}
let textDisplayPreferences = null, messageChanges = null, newPersonMarker = null;
const displayRules = () => textDisplayPreferences?.enabled ?? [];

function toggleMessageChanges(id, revision) {
  messageChanges?.toggle(id, revision);
  const focus = document.activeElement;
  let replacement = null;
  const redraw = (card, item, paintByline) => {
    if (!card || item?.id !== id || revisionOf(item) !== revision) return;
    const author = card.querySelector(':scope > .message-author');
    const focused = author?.contains(focus) && focus?.classList.contains('message-changes-toggle');
    const preview = card.querySelector(':scope > .message-preview');
    if (preview) redrawMessageWords(preview, displayRules(), { showChanges: messageChanges.shown(id, revision) });
    if (author) paintByline(author, item);
    if (focused) replacement = author.querySelector('.message-changes-toggle');
  };
  keepListAnchor(() => {
    const entry = messageEntries.get(id);
    redraw(entry && cardIn(entry), views.messages.get(id), paintCardAuthor);
    topicPins?.forEachCard((card, item) => redraw(card, item, paintPinnedAuthor));
  });
  if (reader?.dialog.open && reader.source?.source_ref?.kind === 'message' && reader.source.source_ref.id === id && !reader.presentation?.sourceUnavailable) {
    const origin = $('reader-origin'), focused = origin?.contains(focus) && focus?.classList.contains('message-changes-toggle');
    reader.redrawSource();
    if (focused) replacement = origin.querySelector('.message-changes-toggle');
  }
  replacement?.focus({ preventScroll: true });
}

function redrawTextDisplay() {
  keepListAnchor(() => {
    for (const host of document.querySelectorAll('.message-preview')) redrawMessageWords(host, displayRules());
  });
  // Source-only repaint: no writing, session, read mark or delivery action.
  if (reader?.dialog.open && reader.source?.source_ref?.kind === 'message' && !reader.presentation?.sourceUnavailable) {
    reader.redrawSource();
  }
}

function holdOpeningReads(reads) {
  if (document.visibilityState !== 'visible') return null;
  const hold = reads.holdOpeningReads();
  const finish = allowed => {
    document.removeEventListener('visibilitychange', whenHidden);
    window.removeEventListener('pagehide', cancel);
    hold.finish(allowed);
  };
  const release = () => finish(true), cancel = () => finish(false);
  const whenHidden = () => { if (document.visibilityState !== 'visible') release(); };
  document.addEventListener('visibilitychange', whenHidden);
  window.addEventListener('pagehide', cancel, { once: true });
  return { waiting: hold.waiting, release, cancel };
}

let openingBackground;
let startup = null;
function start() {
  if (!startup) startup = initialize().then(() => {
    notebookDeleting?.start();
    if (!retired && document.body.dataset.ready === 'true') {
      const route = shell.route();
      if (['topic', 'conversation', 'team', 'workspace'].includes(route?.kind))
        window.requestAnimationFrame(() => {
          if (!imageWindowsCurrent()) return;
          imageWindowsForPage().restore();
          run(() => notebookWindowsOf().restore());
        });
    }
  }).catch(error => {
    openingBackground?.cancel();
    throw error;
  }).finally(() => { startup = null; });
  return startup;
}
async function initialize() {
  $('messages').inert = false;
  $('things').inert = false;
  $('inline-composer').inert = false;
  const token = document.querySelector('meta[name="aim-next-session"]')?.content;
  if (!token || token === '__AIM_SESSION_TOKEN__') throw Error('This page needs a session from the Theseus server.');
  resolveIdsWith(null);
  api = new Api(token); api.refused = () => run(reconnect);
  const client = api;
  api.commandChecks = new CommandChecks(api, $('page-notices'), () => !retired && api === client);
  api.readNotices = new ReadNotices($('page-notices'),
    () => !retired && api === client && !client.signedOut && !client.peopleChecking, () => Boolean(releaseToasts?.gap));
  window.addEventListener('pagehide', event => { if (!event.persisted) client.readNotices.dispose(); });
  const openTiming = shell.openingTiming?.(thisRun);
  api.openingTiming = openTiming;
  openTiming?.modulesRan(openTiming.kind === 'cold' ?
    document.querySelector('script[type="module"][src]')?.src : null, appStarted);
  const cachedRun = shell.cachedRun, arrivalRoute = shell.begun;
  const preparedOpening = shell.claimOpening(thisRun, arrivalRoute, token);
  try {
    const preparedBootstrap = await preparedOpening?.bootstrap;
    bootstrap = preparedBootstrap ?? await api.bootstrap();
    if (preparedBootstrap) api.adoptReadFormats(preparedBootstrap);
  }
  catch (error) {
    if (sessionRefused(error)) {
      if (!shell.inPlaceRun) throw error;
      shell.leave();
      return;
    }
    if (!shell.build || !unreached(error)) throw error;
    await shell.recoverLoad();
    return;
  }
  if (cachedRun && bootstrap?.build !== shell.build) { shell.leave(); return; }
  if (!bootstrap?.instance_id || !bootstrap.actor || bootstrap.error) throw Error('The instance and reader identity could not be established.');
  // Each authenticated reader owns the names, misses and in-flight reads.
  const instance = bootstrap.instance_id;
  resolveIdsWith(async (ids, signal) => {
    const stale = () => retired || api !== client || client.signedOut || signal.aborted;
    if (stale()) throw new DOMException('The session ended.', 'AbortError');
    const answer = await client.view('id_links', { ids }, { readClass: 'background', signal });
    if (stale()) throw new DOMException('The session ended.', 'AbortError');
    return checkedView(answer, instance).items;
  }, proseIdOffsets, bootstrap.limits?.id_links);
  if (preparedOpening?.authored(bootstrap) && !notebookReturning()) openingBackground = holdOpeningReads(api);
  let identity = null;
  renewal ??= new SessionRenewal({ api, bootstrap, live: () => live, makeApi: fresh => new Api(fresh),
    unavailable: reason => run(() => identity && readPeopleSessionMarker(window)?.pending
      ? identity.check('marker') : pausePeopleSession(reason)),
    personChange: () => identity?.generation() ?? 0,
    adopted: (fresh, answer) => {
      document.querySelector('meta[name="aim-next-session"]').content = fresh;
      shell.confirmBuild(answer.build);
      if (answer.outline_session !== bootstrap.outline_session) {
        shell.outline?.clearSnapshot?.();
        bootstrap.outline_session = answer.outline_session;
      }
    } });
  if (bootstrap.person) {
    guardPeopleHistory(document, window);
    identity = guardPeopleIdentity(document, { api, renewal,
      pause: () => {
        shell.pausePeopleMoves();
        if (forYouWindow?.sheet?.open) fenceForYou();
      },
      current: () => !retired, resumed: resumeSession, win: window, readMarker: () => readPeopleSessionMarker(window),
      parkSignedOut: () => pausePeopleSession('other-person'),
      confirmedMarker: () => shell.peopleMarker, confirmMarker: marker => { shell.peopleMarker = marker; } });
    checkPeopleIdentity = identity.check;
    shell.watchPeopleSession(trigger => run(() => identity.check(trigger)));
  }
  shell.outline?.confirmSnapshot?.(bootstrap);
  if (!actionTimings) {
    try {
      actionTimings = new ActionTimings({ instanceId: bootstrap.instance_id,
        build: document.querySelector('script[type="module"][src]')?.src?.match(/\/b\/([^/]+)\//)?.[1] ?? 'unversioned',
        burden: () => ({ loaded_messages: views?.messages?.size ?? 0, retained_messages: views ? (feedMessages()?.size ?? 0) : 0,
          rendered_cards: [...messageEntries.values()].filter(entry => entry.isConnected).length, window_limit: 300 }),
        report: actionReporter({ instanceId: bootstrap.instance_id, send: envelope => api.command(envelope),
          authority: () => registry?.runtime?.current ?? bootstrap.authority }) });
      actionTimings.observe();
      window.addEventListener('pagehide', () => actionTimings?.dispose(), { once: true });
    } catch { actionTimings = null; }
  }
  railHotkeysFor(document)?.bind(bootstrap,()=>!retired&&shell.page===thisRun&&document.body.dataset.ready==='true');
  notebookDeleting=await notebookDeleteUI({doc:document,shell,api,bootstrap,current:()=>!retired&&shell.page===thisRun,
    open:async(id,mode,scope)=>{if(!retired)await openNotebook(id,{mode});}});
  notebookTransferDrag({doc:document,bootstrap,rail:()=>panes.outline?.list,current:()=>!retired&&shell.page===thisRun,
    perform:async(id,kind,scope)=>{if(!await openNotebook(id)||retired)return;await openedNotebook(id)?.transferPage(kind,scope);},
    panel: () => $('main'),
    locate: (id, point) => notebookWindowsOf().dropBox(id, point),
    float: (id, point, opener) => floatNotebook(id, { point, opener }),
    refused:words=>panes.outline?.menus.notice(words)});
  topicClosing = await topicCloseUI({ doc: document, shell, api, bootstrap,
    open: openDestination, current: () => !retired && shell.page === thisRun });
  let displayStorage;
  try { displayStorage = window.localStorage; } catch { /* device preferences stay in memory */ }
  newPersonMarker = bootstrap.actor_kind === 'human'
    ? finishNewPersonTextDisplay(bootstrap.instance_id, bootstrap.actor, displayStorage) : null;
  textDisplayPreferences = new TextDisplayPreferences(bootstrap.instance_id, bootstrap.actor, displayStorage);
  messageChanges = new MessageChanges(bootstrap.instance_id, bootstrap.actor, displayStorage);
  paragraphSwitch?.dispose();
  paragraphSwitch=new ParagraphSwitch({doc:document,preferences:textDisplayPreferences,changed:redrawTextDisplay,current:()=>!retired&&shell.page===thisRun});
  // The phone check is a page of its own: no topic, no live updates (docs/device-evidence.md).
  const asked = parseRoute(new URL(location.href));
  if (openingBackground && routeKey(asked) !== routeKey(arrivalRoute)) {
    openingBackground.release(); openingBackground = null;
  }
  if (asked.kind === 'phone-check') { await phoneCheck({ api, bootstrap, topicId: asked.id }); document.body.dataset.ready = 'true'; return; }
  configureCoverAnswers(() => ({ reactions, changed: () => { freshness?.invalidate('acts', 0, true); freshness?.request(); } }));
  sendHistory = new SendHistory({ instanceId: bootstrap.instance_id, actor: bootstrap.actor,
    epoch: () => (registry?.runtime.current ?? bootstrap.authority)?.authority_epoch, storage: () => localStorage });
  coverAsks = new CoverAsks({ instanceId: bootstrap.instance_id, actor: bootstrap.actor, nameOf: displayActor, history: sendHistory,
    available: coverWritingAvailable, eligible: coverAskRecipient, replyBelow: (...args) => run(() => replyBelowCover(...args)),
    transfer: transferCoverAsk, review: showCoverAskRecovery,
    members: topicId => whisperPeople().members(topicId), uploadOwner: () => registry });
  configureCoverActions({ accept: acceptCoverPayload, payloadImage: drawCoverImage, payloadFiles: drawCoverPayloadFiles,
    runs: runServices({ api, binding: () => ({ instance_id: bootstrap.instance_id, authority: registry?.runtime.current ?? bootstrap.authority }),
      canSchedule: () => bootstrap.actor_kind === 'human',
      canRun: topicId => coverWritingAvailable(topicId) && topic?.reader_may_say === true && !topic.replaced_by,
      changed: () => { freshness?.invalidate('acts', 0, true); freshness?.request(); },
      knownReply: id => views?.messages.get(id),
      // Keep a post-edit read independent of any pre-edit answer still in flight.
      readReply: async (ref, whileBusy) => checkedView(await api.view('source', { source_ref: ref },
        { readClass: 'foreground', whileBusy }), bootstrap.instance_id) }),
    colorOf: id => colorShown(id), outsidePerson, canReply: coverWritingAvailable, waitingAskMenu,
    reply: (...args) => run(() => replyBelowCover(...args)),
    replyToChoice: (...args) => run(() => replyToChoice(...args)),
    sharedLinks: (root, topicId) => topicSharedLinks?.topicId === topicId && topicSharedLinks.current()
      ? topicSharedLinks.dossiers.get(root) : null, privateReply: (id, topicId, ...args) => run(() => {
      if (coverWritingAvailable(topicId)) return askFromCover(id, topicId, ...args);
    }),
    writeAsk: (...args) => coverAsks.mount(...args),
    makeRule: (id, topicId, button, quote) => run(() => askFromCover(id, topicId, button, quote, 'tony-hands')),
    sendChoices: sendCoverChoices, useExample: bootstrap.actor_kind === 'human' ? useCoverAsExample : null });
  configureAttachmentMenus(messageAttachmentMenuActions, picturePinItems);
  configureImageWindows((ref, opener) => {
    // Keep a separate editing sheet open with its writing and choices intact.
    if (opener.closest('dialog:modal:not(#reader, .agent-card-output-sheet)')) openImageTab(ref, opener, bootstrap);
    else run(() => openImageWindow(ref, opener));
  });
  configureCoverRefresh(() => ({ api, bootstrap: { ...bootstrap, authority: registry?.runtime.current ?? bootstrap.authority },
    changed: () => { freshness?.invalidate('acts', 0, true); freshness?.request(); },
    paintWindowUpdate: () => { if (menu?.lit?.closest('.message-window')) menu.paintBar(); } }));
  shareLinksFrom(bootstrap.links?.origin);
  releaseToasts = releaseToastsFor(document, bootstrap.instance_id, bootstrap.actor, () => {
    live?.wake();
    return run(reconnect);
  });
  api.readNotices.connect(releaseToasts);
  pageToasts = new PageToasts(document);
  for (const id of ['app-status', 'topic-navigation-status']) {
    const line = $(id);
    connectionRow(line, (text, kind) => releaseToasts.transport(line, text, undefined, kind), (text, options) => {
      if (id === 'topic-navigation-status') {
        const inReader = text && $('reader').matches(':modal');
        pageToasts.show(inReader ? '' : text, { owner: line });
        if (inReader) showLine($('reader-notice'), options.given);
      } else pageToasts.show(text, options);
    });
  }
  window.addEventListener('pagehide', event => { if (!event.persisted) releaseToasts.dispose(); });
  if (liveOffered(bootstrap) && !live) {
    shell.connectionGate = api.connectionGate = () => releaseToasts.gap?.proven && releaseToasts.gap.ready;
    const connectionDown = (stopped, proven = stopped) => {
      if (stopped || proven && !releaseToasts.gap?.proven) api.connectionFence = {};
      releaseToasts.start(stopped, proven);
    };
    api.connectionMissed = () => connectionDown(false, true);
    api.connectionAnswered = (answer, connection) => {
      // A response buffered before a stop cannot reopen the gate.
      if (connection !== api.connectionFence || answer?.instance_id !== bootstrap.instance_id) return;
      recoverToast();
    };
    live = new Live({ token, initialSeq: bootstrap.transport.live.seq, renewing: () => renewal?.running });
    live.listen(event => {
      if (refreshesContent(event) || refreshesReading(event)) api.invalidateViews?.();
      if (event.kind === 'refused') {
        if (peopleAdminPage?.current() && bootstrap.person) return;
        run(reconnect);
      } else if (event.state === 'down') {
        connectionDown(event.stopped === true);
      } else if (event.state === 'live') {
        reached();
        if (releaseToasts.gap) recoverToast();
      }
    });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') live.wake(); });
    window.addEventListener('online', () => live.wake());
    live.start();
  }
  // Whether the page is connected now is its live feed's state (api.mjs contact).
  follow(live);
  if (!attention) {
    attention = new Attention({ api: { view: (name, args, options) => options.readClass === 'background'
      ? api.view(name, args, options) : displayView(api, name, args, options) }, instanceId: bootstrap.instance_id, after: bootstrap.attention?.after,
      doc: document, open: openSent, nameOf: displayActor, current: () => !retired && !shell.peopleFenced });
    deviceSettings.connect({
      people: bootstrap.people_admin === true ? routeHref({ kind: 'people' }) : null,
      permission: () => attention.notifications?.permission,
      request: () => run(() => attention.ask()),
      views: {
        show: (name, person) => name === 'Health' ? showSettingsHealth() : showSettingsPeople(person),
        keepOpen: dismissForm => peopleAdminPage?.keepOpen(dismissForm),
        close: closeSettingsPeople,
      },
    });
    live?.listen(event => {
      if (refreshesContent(event)) attention.refresh(event.kind === 'commit' ? 'commit' : 'reconnect');
      else if (refreshesReading(event)) attention.refresh('reading');
    });
    attention.listen(answer => { if (waitingHost) paintWaiting(waitingHost, answer, (id, title) => openDestination({ kind: 'topic', id }, title), displayActor); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') attention.refresh('visibility'); });
    if (!(asked.kind === 'topic' && asked.message && !asked.land && !asked.act)) attention.refresh();
  }
  if (!healthLight) {
    // The Health link lights on every page while Core says something is red.
    // The live feed says what is red with every commit; a commit that comes
    // without it, the page opening and the page coming back into view read
    // it, and it says it could not check while the feed is down
    // (health-light.mjs).
    healthLight = new HealthLight({ link: $('health-link'), settings: $('settings-open'),
      feed: () => live?.state === 'down' && !releaseToasts.gap ? null : live?.state ?? null,
      held: () => Boolean(releaseToasts.gap),
      observe: answer => { if (!retired) releaseToasts.observe(answer); },
      read: async () => checkedView(await api.view('health_light', {}, { readClass: 'background' }), bootstrap.instance_id) });
    live?.listen(event => run(() => healthLight.heard(event)));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') run(() => healthLight.load()); });
    run(() => healthLight.load());
  }
  deviceSettings.account(bootstrap, displayActor(bootstrap.actor), async () => {
    await peopleWriting('keepPeopleWriting');
    await changePeopleSession(window, signal => endPeopleSession(api, undefined, signal));
    await pausePeopleSession('signed-out');
    location.replace('/');
  }, {
    list: async () => {
      const items = [];
      let cursor = 0;
      do {
        const answer = validate(await api.view('my_operator_grants', { cursor }));
        items.push(...answer.items);
        cursor = answer.next_cursor;
      } while (cursor !== null);
      return items;
    },
    end: grant => endOperatorGrant(api, bootstrap, grant),
    command: (envelope, options) => client.command(envelope, options),
  });
  document.addEventListener('focusin', event => {
    if (!retired) releaseToasts.place();
    const list = event.target?.getAttribute?.('list');
    if (list === 'directory-names') refreshDirectory();
    if (list === 'addressable-names') refreshMembers();
  });
  let route = asked;
  const newTopicArrival = shell.inPlaceRun && asked.kind === 'topic' && asked.act === 'topic-write';
  if (route.kind === 'health' || route.kind === 'people') {
    // Legacy links open over Outcomes. Keep the deep link through reload,
    // and replace this same history entry on a section change or dismissal.
    route = { kind: 'root' };
    const rename = (name, person) => {
      if (retired) return;
      const target = name === 'People' ? { kind: 'people', ...(person && { person }) }
        : name === 'Health' ? { kind: 'health' } : route;
      shell.rename(target);
    };
    await deviceSettings.openPage(asked.kind === 'people' ? 'People' : 'Health', asked.person, rename);
    if (retired) return;
  }
  let openingId = openingTopic(route);
  const arrivalNavigation = landingSerial, quotedNotebook = notebookQuoteRoute(route);
  let initialNote = preparedOpening?.note(bootstrap) ?? null;
  if (route.page && !quotedNotebook && !initialNote) {
    try {
      const resolved = await resolveTopicLink(route, {
        read: (name, args) => api.view(name, args, { readClass: 'foreground' }),
        instanceId: bootstrap.instance_id, current: () => !retired,
      });
      if (retired) return;
      if (resolved && (resolved.kind !== route.kind || resolved.id !== route.id)) {
        route = resolved;
        openingId = openingTopic(route);
        history.replaceState(history.state, '', routeHref(route));
      }
    } catch { /* Core did not confirm new ownership; ordinary reads keep their refusal. */ }
  }
  // Resolve old Team links before dispatch. Outcomes that predate their
  // Conversation still have the standalone Team page.
  let teamLanding = null;
  if (route.kind === 'team') {
    const found = validate(await api.view('conversation', { workspace_id: route.id })).conversation;
    if (retired) return;
    if (found) {
      teamLanding = { gridMember: route.member, creation: Boolean(route.newAgent), ...takeAgentsReload(routeKey(route)) };
      route = topicAgentsTarget(found.topic_id);
      shell.rename(route, location.hash);
    }
  }
  if (!['topic', 'conversation'].includes(route.kind)) {
    void refreshDirectory();
    await initializeOutcomePage(route);
    if(['root','workspace'].includes(route.kind))run(()=>initializeUnfinished(route));
    return;
  }
  if (!colors) {
    colors = new AgentColors({ api, instanceId: bootstrap.instance_id, authority: () => registry?.runtime.current ?? bootstrap.authority });
    colors.listen(paintAgentColors);
  }
  const colorsRead = openingId ? null : colors.load('foreground').catch(() => {});
  if (!quotedNotebook && topicLinkNeedsLookup(route)) {
    try {
      const resolved = await resolveTopicLink(route, {
        read: (name, args) => api.view(name, args, { readClass: 'foreground' }), instanceId: bootstrap.instance_id,
      });
      if (resolved) {
        route = resolved;
        if (Number.isSafeInteger(bootstrap.transport?.live?.seq)) openingId = openingTopic(route, route.id);
      }
    }
    catch { /* An unconfirmed label keeps the route's existing startup path. */ }
    if (!['topic', 'conversation'].includes(route.kind)) {
      void refreshDirectory();
      await initializeOutcomePage(route);
      if (['root', 'workspace'].includes(route.kind)) run(() => initializeUnfinished(route));
      return;
    }
  }
  // An outcome's conversation is its one topic of kind conversation (outcome-conversation.mjs).
  let topicId = route.id;
  const wikiAccess = route.wiki ? await readWikiAddress(route) : null;
  if (retired) return;
  if (wikiAccess === 'closed') {
    const host = topicKnowledgeHost = $('topic-knowledge');
    await paintClosedWikiAddress(host);
    if (retired) return;
    $('topic-title').closest('.topic-header').hidden = true;
    document.body.dataset.topicKnowledge = '';
    document.body.dataset.ready = 'true';
    shell.failed(thisRun);
    return;
  }
  // A message's link names the message to open once the page is up (docs/links.md).
  const anchored = route.kind === 'topic' && route.act !== 'discussion-answer' ? route.message ?? null : null;
  const anchoredLand = route.land, anchoredDossier = anchoredLand === 'dossier';
  const addressedDossier = anchored && (anchoredDossier || anchoredLand === 'question');
  const addressGesture = addressedDossier ? readingGesture : null;
  const menuArrival = route.act ? { ...route } : null;
  const openingMessageLink = Boolean(anchored && !anchoredLand && !menuArrival);
  const openingPeopleLink = Boolean(bootstrap.person && openingMessageLink);
  // So does a Notebook page's link, the page and perhaps its revision.
  const pageAnchor = route.kind === 'topic' && route.page ? { id: route.page, revision: route.revision ?? null } : null;
  const teamAgentArrival = route.kind === 'conversation' && route.member
    ? { member: route.member, waiting: route.wait ?? null, returnToTeam: true } : null;
  // A topic's unread count opens it at its oldest unread message (item 613).
  const atUnread = route.kind === 'topic' && route.at === 'unread';
  const atLatest = route.kind === 'topic' && route.at === 'latest';
  const atWaiting = route.kind === 'topic' && (route.at === 'waiting' || anchoredLand === 'waiting' || anchoredLand === 'preview');
  let anchoredSource;
  if (anchored && !atWaiting) {
    try {
      anchoredSource = checkedView(await api.view('source', { source_ref: { kind: 'message', id: anchored } },
        { readClass: 'foreground', openingTrigger: 'link_destination' }), bootstrap.instance_id);
      topicId = anchoredSource.topic_id;
    } catch (error) {
      if (openingMessageLink) attention.refresh();
      throw error;
    }
  }
  if (anchored || pageAnchor || atUnread || atLatest || atWaiting) {
    route = { kind: 'topic', id: topicId };
    if (!menuArrival && !openingPeopleLink) shell.rename(route, location.hash);
  }
  if (route.kind === 'conversation') {
    const found = validate(await api.view('conversation', { workspace_id: route.id })).conversation;
    if (retired) return;
    if (!found) {
      route = { kind: 'workspace', id: route.id };
      shell.rename(route, location.hash);
      openingBackground?.release(); openingBackground = null;
      void refreshDirectory();
      await initializeOutcomePage(route);
      run(() => initializeUnfinished(route));
      return;
    }
    topicId = found.topic_id;
    route = { kind: 'topic', id: topicId };
    if (!teamAgentArrival) shell.rename(route, location.hash);
  }
  // The saved feed position precedes topic, messages and Notebook startup reads.
  const preparedSnapshot = openingId === topicId && !notebookReturning() ? await preparedOpening?.snapshot(bootstrap) : null;
  const opening = preparedSnapshot === undefined ? await readTopicOpening(api, bootstrap, topicId, undefined, shell.forYouDismissals) : preparedSnapshot;
  if (!opening && openingBackground) { openingBackground.release(); openingBackground = null; }
  if (retired) return;
  const latestContentCommit = () => live?.browserVersions?.content ?? live?.seq ?? 0;
  let noteThrough = opening?.commit;
  // Reuse the confirmed page only while its owning Notebook is at the same
  // version. If the page moved meanwhile, its current owner still wins.
  if (pageAnchor && initialNote && (initialNote.source_ref?.id !== pageAnchor.id ||
      initialNote.owner_scope?.kind !== 'topic' || initialNote.owner_scope.id !== topicId ||
      !Number.isSafeInteger(opening?.notebookVersion) ||
      initialNote.relevant_versions?.notebook !== opening.notebookVersion)) {
    initialNote = null;
    try {
      const resolved = await resolveTopicLink({ kind: 'topic', id: topicId, page: pageAnchor.id }, {
        read: (name, args) => api.view(name, args, { readClass: 'foreground' }), instanceId: bootstrap.instance_id,
        current: () => !retired && landingSerial === arrivalNavigation,
        openedPage: page => { initialNote = page; noteThrough = page.commit_seq; },
      });
      if (retired || !resolved) return;
      if (resolved.kind !== 'topic' || resolved.id !== topicId) { shell.leave(routeHref(resolved)); return; }
    } catch { /* The sheet shows a refused or disconnected read. */ }
  }
  // Both saved checkpoints precede the separate view reads on other routes.
  const checkpoint = opening ? opening.checkpoint : await initialViews({ api, bootstrap, topicId, load: async () => {} });
  const actorCheckpoint = opening ? opening.actorCheckpoint : await actorBaseline({ api, bootstrap });
  // The directory's snapshot must follow the checkpoint that covers its changes.
  void refreshDirectory(true).catch(() => {});
  const holds = id => Boolean(dossierHeads?.records.has(id));
  visitNew = visitNewFor(document, { instanceId: bootstrap.instance_id, actor: bootstrap.actor, authority: bootstrap.authority,
    human: bootstrap.actor_kind === 'human' });
  arrivalsForFeed = null;
  coldReplyIds.clear();
  const positionReading = bootstrap.actor_kind === 'human' && bootstrap.read_formats?.dossier_reading?.includes('dossier-reading-v1');
  const audienceChanged = positionReading ? (id, forReader, changedReading) => {
    if (forReader === false && visitNew?.has(id)) clearVisitNew(id);
    if (changedReading) queueReadingPaint(id);
    if (forReader === false && views.line?.id === id && !marks?.state(id)?.marked) {
      views.line = null;
      placeLineAfresh();
      placeLine();
      run(loadUnread);
    }
  } : null;
  views = new TopicViews({ instanceId: bootstrap.instance_id, topicId, reader: bootstrap.actor, paint: paintViews,
    invalidate: (key, version, force) => freshness?.invalidate(key, version, force),
    requestRefresh: options => freshness?.request(options), holds, reading, actMessages: feedMessages, audienceChanged, arrived: items => {
    visitNew.arrive(items);
    // Keep live arrivals until the feed paints, including during a held press.
    arrivalsForFeed ??= new Set();
    for (const item of items) if (inArrivalScope(item.id, item)) arrivalsForFeed.add(item.id);
  }, window: topicWindowOptions, evicted: queueWindowEvictions, offPageActs: () => {
    stackFeed?.shelf?.refresh();
    refreshDossierCounts();
  } });
  const headViews = views;
  const inspectWindow = () => {
    if (views !== headViews || retired) return null;
    const full = new Set(views.messages.keys()), heads = [];
    for (const [id, record] of dossierHeads?.records ?? []) if (record.state === 'available') { full.add(id); heads.push(id); }
    for (const source of [reader?.source, registry?.current?.source]) if (source?.source_ref?.kind === 'message') full.add(source.source_ref.id);
    if (messageEdit?.id) full.add(messageEdit.id);
    return { budget: 300, fullRecords: full.size, canonicalDOM: messageEntries.size,
      loaded: [...views.messages.keys()], heads, runs: new Set(views.runs.values()).size, hints: views.windowHints.size,
      gaps: views.windowGaps.length, protected: [...topicWindowOptions().pins], pressure: views.windowPressure,
      documents: cardDocumentStates.size, replySurfaces: cardReplies?.rows.size ?? 0, sourcePresentations: registry?.cards.size ?? 0,
      originalOperations: [...registry?.sessions.values() ?? []].reduce((n, session) => n + session.editor.submissions.filter(item => item.status !== 'confirmed').length, 0) };
  };
  const inspection = Symbol.for('theseus.topicWorkingSet'); window[inspection] = inspectWindow;
  window.addEventListener('pagehide', () => { if (window[inspection] === inspectWindow) delete window[inspection]; windowReadSerial++; });
  dossierHeads = new DossierHeads({ topicId,
    read: (name, args) => api.view(name, args, { readClass: 'background' }).then(answer => checkedView(answer, bootstrap.instance_id)),
    current: () => views === headViews && !registry?.disposed && !topicUnavailable && !authorityReviewPending(),
    changed: () => paintViews('messages') });
  const result = opening?.header ?? validate(await displayView(api, 'topic', { topic_id: topicId })); topic = result.topic;
  views.topic = topic; views.participants = result.participants;
  if (topic.id !== topicId) throw Error('The topic identity could not be confirmed.');
  const partner = privatePartner(topic, result.participants, bootstrap.actor);
  if (partner) {
    dossierHeads = null;
    $('messages').dataset.direct = '';
    personPage = buildPersonPage(partner, topic.id);
  }
  railTag = savedRailTag();
  here = { workspaceId: topic.workspace_id, outcomesKey: live?.outcomes ?? bootstrap.outline_version,
    title: partner ? 'People' : topic.outcome_title ?? (newTopicArrival ? 'This outcome' : topic.workspace_id), view: null, conversation: topic.kind === 'conversation' };
  document.body.toggleAttribute('data-outcome-conversation', here.conversation);
  const dossierPaging = views.dossierPaging = !partner && ['topic', 'conversation'].includes(topic.kind) ? {
    topicId, cursor: null, replies: new Map(), newest: 0, countAt: -1, gaps: [], gapButtons: new Map(),
  } : null;
  if (dossierPaging) {
    views.messageTarget = result.summary.latest_message_id;
    openDossiers = new OpenDossiers({ title: $('topic-title'), newMessage: $('new-message'), read: readOpenDossiers, readCurrent: canReadOpenDossiers, projectWait: projectOpenDossierRow,
      jump: jumpOpenDossier, jumpUnread: root => followDossierJump(() => jumpOpenDossierUnread(root)), restore: landKeptDossier, menu: menuOpenDossier, snoozeMenu: menuSnoozedDossier,
      mayMove: () => !partner && canReadOpenDossiers() && !shell.peopleFenced && !holdCardReplyRestores,
      planMove: (rows, way) => stackFeed?.planRailMove(rows, way) ?? { reason: 'The feed is still loading' },
      prepareJoin: async (rows, current, titlesMatch) => {
        const feed = stackFeed;
        if (!feed) throw Error('The feed is still loading');
        const join = await feed.prepareRailJoin(rows, () => feed === stackFeed && current(), titlesMatch);
        return async () => {
          const view = singleDossier;
          // A positions refresh can clear the joined center before its receipt settles.
          const follow = view?.enabled && view.root === rows[0].root_id && feed.singleDossierWorkflow.sameSelection();
          const undo = await join();
          if (!undo || feed !== stackFeed) return;
          if (follow && follow() && view.enabled && (!view.root || view.root === rows[0].root_id))
            openSingleDossier(rows[1].root_id, { focus: false }).catch(failed);
          return undo;
        };
      },
      writeMove: (plan, way) => stackFeed?.moveFromRail(plan, way),
      tearLayer: $('message-windows'), openWindow: openDockDossierWindow,
      openLink: root => window.open(routeHref({ ...topicTarget(topicId, root), land: 'dossier' }), '_blank',
        'noopener,noreferrer'),
      inWindow: root => messageWindows?.topicId === topicId && messageWindows.hasDossierWindow(root),
      currentChanged: syncForYouDossier, chooseView: bootstrap.actor_kind === 'human' ? chooseDossierView : null,
      openNotices: openDockNotices,
      feedInvalidated: () => singleDossier?.wheelhouse?.feedRowsChanged(),
      rowsChanged: () => {
        syncDockNotices();
        singleDossier?.returning?.retry?.();
        singleDossier?.notify();
      },
      headerVisible: dossierHeaderVisible, quietDossier: placeOpenDossier, centeredDossier: () => singleDossier?.root,
      trash: trashOpenDossier,
      focusKept: root => {
        const focus = feedOf().focusAfterDossier(root, undefined, false);
        return () => { panes.things?.leave(); focus(); };
      },
      undo: (atHeading, atDockRow) => {
        return atHeading ? stackFeed?.undo() : (atDockRow && stackFeed?.undoBatch('dock-move')) ||
          stackFeed?.undoBatch('rail-dossier-shortcut') || stackFeed?.undoBatch('kept-dossier');
      }, failed });
    openDossiers.setTag(railTag);
    if (bootstrap.actor_kind === 'human') {
      singleDossier = new SingleDossierView({ dock: openDossiers, preference: bootstrap.steady_dossier_order,
        open: openSingleDossier, position: singleDossierPlace,
        section: () => {
          const section = dossierSection(singleDossier.root);
          return section?.hasAttribute('data-center-dossier') ? section : null;
        },
        dossierRecord: root => {
          const record = views.messages.get(root);
          // Undo of a saved choice can reopen the dossier on the rail
          // before the positions read reaches the member page.
          const position = stackFeed?.railPosition(record?.stack_position);
          return position && position !== record.stack_position ? { ...record, stack_position: position } : record;
        },
        preload: (root, still = () => true) => {
          const view = singleDossier, access = listAccessEpoch;
          const current = () => canReadOpenDossiers() && view.enabled && access === listAccessEpoch && still();
          return current() && prepareSingleDossier(root, current, true);
        },
        paint: paintSingleDossier });
    }
  }
  paintHeader(topic);
  operatorWriting($('topic-title').parentElement, {
    api, bootstrap, topic, writerName: displayActor(bootstrap.actor),
    current: () => !holdCardReplyRestores && !retired && !shell.peopleFenced && topic?.id === topicId && !topic.archived &&
      !topicUnavailable && !outcomeReached && !authorityReviewPending(),
    refresh: () => run(() => freshness?.request({ refresh: true })),
  });
  // "Tools this topic improves" is read when Topic settings opens.
  // One for the topic being read: a topic reached in place replaces the one before, so its chips never paint here.
  settings ??= new TopicSettings({ dialog: $('topic-settings'), menu: $('topic-menu'), heading: $('settings-title'), close: $('settings-close'),
    opened: () => { topicState?.restoreTitleSurface(); const tools = topicTools; if (tools) run(() => tools.load()); } });
  $('topic-settings').querySelector('[data-wiki-reading]')?.remove();
  $('topic-tools').hidden = true; $('topic-tools').replaceChildren();
  topicTools = here.conversation ? null : new TopicTools({ host: $('topic-tools'), topicId: topic.id, instanceId: bootstrap.instance_id, read: pipelineView, send: pipelineSend });
  // Every independent read starts in this turn after the confirmed topic.
  // Read the first window independently of per-tab writing recovery.
  const startJournal = (timing = null) => openJournal({
    instanceId: bootstrap.instance_id, actor: bootstrap.actor, ...(bootstrap.person ? { person: true } : {}),
    ...(timing ? { timing } : {}),
  }).then(opened => ({ opened }), error => ({ error }));
  const journalRead = startJournal(openTiming);
  const recoveryAccess = listAccessEpoch;
  let writingRecovery = null;
  let finishWritingArrival = null;
  const retryTopicWriting = async () => {
    await writingRecovery;
    if (!retired && holdCardReplyRestores) await recoverTopicWriting();
  };
  const recoverTopicWriting = (state = null, pending = null) => {
    if (writingRecovery) return writingRecovery;
    $('messages').setAttribute('aria-busy', 'true');
    if (openingMessageLink) $('messages').inert = true;
    $('inline-composer').inert = true;
    writingRecovery = (async () => {
      const { opened, error } = journal ? {} : await (pending ?? startJournal());
      if (retired || registry.disposed || shell.peopleFenced || topicUnavailable || authorityReviewPending()) {
        opened?.close(); return;
      }
      if (!journal) {
        if (!opened) { inline.fail(error); return; }
        if (!registry.useJournal(opened)) { opened.close(); return; }
        journal = opened;
      }
      await initializeInlineComposer(recoveryAccess === listAccessEpoch ? state : null, pending ? openTiming : null, retryTopicWriting);
      if (retired || !registry.inline || registry.disposed || shell.peopleFenced || topicUnavailable || authorityReviewPending()) return;
      holdCardReplyRestores = false;
      $('inline-composer').inert = false;
      $('messages').inert = false;
      $('things').inert = false;
      coverAsks.useJournal(journal);
      syncCardReplies();
      noteRead();
      finishWritingArrival?.();
    })().finally(() => {
      writingRecovery = null;
      // A failed journal or composer leaves the addressed landing for
      // Retry. It must not keep the independent Dossiers list waiting.
      if (holdCardReplyRestores) openDossiers?.finishAddress();
      if (!retired) {
        $('messages').removeAttribute('aria-busy');
        $('inline-composer').inert = false;
        // The failed composer disables its writing. Allow its Retry button
        // in the feed when the reader closes the admitted source.
        if (openingMessageLink && !topicUnavailable && !shell.peopleFenced && !authorityReviewPending()) $('messages').inert = false;
      }
    });
    return writingRecovery;
  };
  let messageAnswer, memoryAnswer, workspace;
  try {
    if (opening) {
      // The atomic opening carries dossier previews, not a contiguous sequence.
      messageAnswer = partner ? checkedView(await displayView(api, 'topic_messages',
        { topic_id:topicId, audience:'all', direction:'before', limit:30 }), bootstrap.instance_id) : opening.feed;
      openTiming?.burstAnswered();
      if (newTopicArrival && !partner) {
        workspace = await displayView(api, 'workspace', { workspace_id: topic.workspace_id })
          .then(answer => validate(answer).workspace).catch(() => null);
      }
    } else [messageAnswer, memoryAnswer, , workspace, , outcomeMembers] = await Promise.all([
      (dossierPaging ? displayView(api, 'topic_dossiers', { topic_id: topicId, ...answerDismissalArgs(bootstrap, shell.forYouDismissals) }) :
        displayView(api, 'topic_messages', { topic_id: topicId, audience: 'all', direction: 'before', limit: 30 }))
        .then(answer => checkedView(answer, bootstrap.instance_id)),
      displayView(api, 'memory_items', { owner_scope: views.scope, limit: 20 }).then(answer => checkedView(answer, bootstrap.instance_id)),
      colorsRead ?? colors.load('foreground').catch(() => {}),
      partner ? null : api.view('workspace', { workspace_id: topic.workspace_id }).then(answer => validate(answer).workspace).catch(() => null),
      wakeLights.load(),
      partner ? [] : readMembers(api, bootstrap.instance_id, topic.workspace_id).catch(() => null),
    ]);
  } catch (error) {
    // A refused list may finish before the device opens its journal. Close
    // that attempt's journal when it arrives, never a newer startup's owner.
    journalRead.then(({ opened }) => opened?.close());
    throw error;
  }
  openTiming?.burstAnswered();
  const teamLink = $('topic-team-link');
  let keptRead = 0;
  const paintWorkspace = workspace => {
    if (workspace && outcomeTitle?.workspace?.version > workspace.version) return;
    // A live read may have overtaken the deferred opening read.
    if (!here.nameRefreshed) paintTopicWorkspaceName(workspace);
    if (!workspace) return;
    enableNewTopic(workspace.id);
    // When an outcome ends it leaves the active list. Its provisional row
    // gets the name from this page, including any rename since arrival.
    if (here.conversation && shell.handles && shell.handles.workspaceId === workspace.id) shell.handles.workspaceTitle = workspace.title;
    // A reached, archived or completed outcome's messages are kept to read: none offers Edit. Read in the background; Core
    // refuses an edit there anyway. Archived or completed (item 404), the header says so, with Bring back for its owner.
    const readKept = async () => {
      const serial = ++keptRead, access = listAccessEpoch;
      const answer = await api.view('outcome_light', { workspace_id: workspace.id }, { readClass: 'background' });
      if (retired || topicUnavailable || access !== listAccessEpoch || serial !== keptRead) return;
      const light = checkedView(answer, bootstrap.instance_id);
      const reached = keptToRead(light);
      if (outcomeReached !== reached) {
        outcomeReached = reached;
        topicKnowledge?.paste?.refresh();
        singleDossier?.wheelhouse?.refresh();
        paintPhoneForYou();
        for (const [id, entry] of messageEntries) {
          const item = feedMessages().get(id);
          if (item?.question?.choice_rows?.length || item?.question?.checks?.length) paintCardChoiceRows(cardIn(entry), item);
        }
      }
      paintKeptLine($('outcome-kept'), light, workspace.owner_id === bootstrap.actor ? async () => {
        const current = validate(await api.view('workspace', { workspace_id: workspace.id })).workspace;
        await sendEnd(pipelineSend, workspace.id, 'open', current.version);
        await readKept();
        freshness?.request();
        $('inline-writing-body').focus();
      } : null);
    };
    readKept().catch(() => {});
  };
  paintWorkspace(workspace);
  teamLink.replaceChildren(glyph('agents', document, 16), node('span', 'Agents'));
  teamLink.href = routeHref(topicAgentsTarget(topic.id));
  const knowledgeOverview = topicWikiTarget(topic.id);
  desktopTopicBar = new TopicHeaderBar({
    header: $('topic-title').closest('.topic-header'), title: $('topic-title'), people: $('topic-people'), team: teamLink,
    reader: bootstrap.actor,
    pillMenu: openTopicPillMenu,
    feed: () => openFeedTab(true),
    agents: openAgentsTab,
    knowledge: opener => openDestination(knowledgeOverview, undefined, opener),
    knowledgeHref: routeHref(knowledgeOverview),
    refresh: () => { participantsPanel?.paint(); panes.outline?.paintHeader(); if (topic) paintHeader(topic); },
    closePicker: () => { if (participantsPanel && !participantsPanel.row.hidden) participantsPanel.toggle(false, false); },
    forYou: bootstrap.actor_kind === 'human' ? async opener => {
      const topicId = topic?.id, landing = landingSerial;
      const panel = await run(openForYouWindow);
      // A newer landing owns the page even if this lazy open later refuses.
      if (!topicId || topic?.id !== topicId || !opener.isConnected || landingSerial !== landing) return null;
      if (!panel) return false;
      return await run(() => {
        const shown = topicWaitFeedback(document, withTopicDisplayTitle(topicWithWaitCounts(topic)), bootstrap.actor, askRevision, askDossier);
        panel.setTopic(shown.id, shown.title, topicForYouCount(shown), topicAnswerCount);
        return panel.openTopic(opener);
      }) === true;
    } : null,
    jump: id => run(() => {
      if (closeTopicKnowledge() === false) return false;
      return closeTopicAgents(false) && landOnTopicWait(id, ++landingSerial, { fromHeader: true });
    }),
    done: () => topicState?.markDone(),
    sourceTime: (id, record) => record?.asks?.find(ask => ask.message_id === id)?.since_ms ??
      (views?.messages.get(id) ?? (views && feedMessages().get(id)))?.sent_ms,
  });
  if (bootstrap.actor_kind === 'human') $('phone-for-you').onclick = event => {
    const opener = event.currentTarget;
    run(() => openPhoneForYou(opener));
  };
  paintPhoneForYou();
  participantsPanel = new PeoplePanel({ choiceName: personChoice, host: $('participants'), label: 'Add someone to this topic', dismissible: true,
    trailing: teamLink, placement: { get active() { return desktopTopicBar?.active; },
      pickerChanged: open => desktopTopicBar?.pickerChanged(open),
      place: (pills, chips, people, add) => desktopTopicBar?.place(pills, chips, people,
        dossierPaging ? dossierPaging.agentAttention ?? null : {}, add) },
    visiting: topicVisitingAgents,
    candidates: () => outcomeMembers
      ? outcomeMembers.filter(person => person.enabled !== false).map(({ actor_id, ...person }) => ({ ...person, id: actor_id }))
      : directoryPeople,
    topicAdd: {
      hasTeam: () => outcomeMembers !== null,
      title: () => $('workspace-name').textContent,
      showAll: opener => run(() => showTopicAgents({ opener, outside: true })),
      mayInviteOutside: () => topic?.id === topicId && mayInviteOutsideAgent(topic),
      inviteOutside: opener => run(() => openOutsideAgentInvite(topic, opener)),
      current: () => topic?.id === topicId && !retired && !topicUnavailable &&
        !shell.peopleFenced && !api.signedOut && !authorityReviewPending(),
      changed: () => {
        topicAgents?.page?.paint();
        paintVisitorRecipients();
      },
      arrived: (id, present) => {
        const arrivals = topicAgents?.page?.topicRoster?.arrivals;
        if (present) arrivals?.add(id);
        else arrivals?.delete(id);
      },
    },
    opened: () => refreshMembers(),
    add: (id, revision) => setParticipation(id, true, revision),
    remove: (id, revision) => setParticipation(id, false, revision),
    named: topicTeamName, badge: name => topicTeamBadges.get(name?.dataset.topicTeam), light: wakeLight, pill: participantPill,
    read: async () => (await readTopic()).participants });
  teamLink.onclick = event => followPlainLink(event, () => openAgentsTab(teamLink));
  const headerNote = topic.kind === 'conversation' ? null : $('phone-note');
  const popupCreate = openDossiers?.popupCreate;
  for (const button of [$('new-message'), popupCreate, headerNote]) {
    button?.addEventListener('click', event => {
      if (partner) {
        event.preventDefault();
        event.stopImmediatePropagation();
        personPage.show('messages');
        inline?.popWithRecipients([partner], { returnFocus: personPage.chip, intent: 'tell' });
        return;
      }
      if (button !== headerNote && openDossiers) {
        // A button inside the disclosure never folds it. On a phone, release
        // the page from the right rail before opening the composer dialog.
        event.preventDefault();
        if (panes.things?.isOpen()) panes.things.close(true);
      }
      const fromKnowledge = Boolean(topicKnowledgeHost);
      if (closeTopicKnowledge() !== false && closeTopicAgents(false)) {
        if (fromKnowledge) resumeDossierReturn();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    }, { capture: true });
  }
  if (popupCreate) popupCreate.onclick = () => {
    // Return to the count that opened Dossiers, even with a visible rail.
    openDossiers.close(true);
    inline?.pop('message', { returnFocus: document.activeElement });
  };
  // The joined wake/member reads inform the topic's participants and who can receive a message.
  paintParticipants(topic, result.participants);
  // The topic as the topic view gives it, read once after a change that was not confirmed.
  const readTopic = async () => validate(await registry.cleanup.list(options => api.view('topic', { topic_id: topicId }, options)));
  topicState = new TopicStatePanel({ host: $('topic-state'), reader: bootstrap.actor, nameOf: displayActor, refresh: () => freshness?.request(), painted: paintHeader, read: readTopic,
    titleSurface: here.conversation || partner ? null : { host: $('topic-title-edit'), title: $('topic-title'), pencil: $('topic-title-rename') },
    // Words not saved are shown, in Topic settings, even when leaving it was what saved them.
    attention: () => { if (!$('topic-settings').open) settings.open(); },
    // Each save names its operation: sent again, it is the same command, and Core answers what it holds for it.
    send: (current, args, fields, operation_id) => topicClosing.send(current, topicUpdateEnvelope(bootstrap, current, args, fields, operation_id)),
    sendNote: (current, note, revision, operation_id) => {
      const { authority_id, authority_epoch } = bootstrap.authority;
      return api.command({ v: 1, instance_id: bootstrap.instance_id, operation_id, kind: 'responsibility.set',
        target: { topic_id: current.id }, expected: { responsibility_revision: revision, authority: { authority_id, authority_epoch } }, args: { note } });
    } });
  if (here.conversation) {
    const button = $('outcome-menu'), id = topic.workspace_id;
    const current = () => !retired && shell.page === thisRun && !topicUnavailable && !shell.peopleFenced && !authorityReviewPending();
    const readOutcome = async () => {
      const { workspace } = await pipelineView('workspace', { workspace_id: id });
      if (workspace?.id !== id || !Number.isInteger(workspace.version)) throw Error('The outcome could not be confirmed.');
      return workspace;
    };
    const syncOutcome = async (workspace, force = false) => {
      if (outcomeTitle.workspace?.version > workspace.version) return;
      const renamed = topic.outcome_title !== workspace.title || here.title !== workspace.title;
      outcomeTitle.paint(workspace, organises(workspace, bootstrap.actor));
      if (!force && !renamed) return;
      // Header repaints read the topic projection as well as the editor.
      topic.outcome_title = workspace.title;
      paintWorkspace(workspace);
      await panes.outline?.reload();
    };
    const changed = async () => {
      if (!current()) return;
      const access = listAccessEpoch;
      freshness?.invalidate('topic', 0, true);
      freshness?.request({ refresh: true });
      const workspace = await readOutcome();
      if (!current() || access !== listAccessEpoch) return;
      await syncOutcome(workspace, true);
    };
    outcomeTitle = makeOutcomeTitle({ menuButton: button, current, changed: () => run(changed) });
    // Opening the Conversation needn't wait for a workspace read. Check its
    // revision and permissions at the point of use, even on a warm page.
    button.onclick = () => run(async () => {
      if (!current()) return;
      if (conversationMenu?.root.isConnected) { conversationMenu.close(true); return; }
      const access = listAccessEpoch, handles = shell.handles;
      const valid = () => current() && access === listAccessEpoch && handles === shell.handles;
      const pending = new AbortController();
      const cancel = () => pending.abort();
      const options = { capture: true, signal: pending.signal };
      document.addEventListener('pointerdown', cancel, options);
      document.addEventListener('keydown', cancel, options);
      try {
        const workspace = await readOutcome();
        if (pending.signal.aborted || !valid()) return;
        await syncOutcome(workspace);
        if (pending.signal.aborted || !valid() || outcomeTitle.workspace.version > workspace.version) return;
        const items = outcomeHeaderChoices(workspace, {
          conversation: true, current: valid,
          onboarding: () => openDestination({ kind: 'workspace', id, act: 'onboarding' }, workspace.title),
          end: async key => {
            const commands = panes.outline?.menus?.commands;
            if (!commands || !handles) return status('Outcome actions are still loading. Try again in a moment.');
            await commands.end(handles, workspace, key);
            if (valid()) await changed();
          },
        });
        conversationMenu = openMessageMenu({ anchor: button, label: 'This outcome', sheet: true, items });
      } finally { cancel(); }
    });
  }
  shell.guardBackgroundReload(() => topicState.hasUnprotectedWriting || outcomeTitle?.hasUnprotectedWriting);
  topicState.paint(topic, result.participants);
  // The outcome's target, one closed line above the conversation (D10).
  views.outcomeTarget = result.outcome_target ?? null;
  paintCurrentTarget();
  // The images #img offers (topic_images, docs/conversation.md), and one image's
  // verified bytes, read through the message that carries it.
  const topicImages = async editor => checkedView(await registry.cleanup.list(options => api.view('topic_images', { topic_id: editor.context.topicId }, options)), bootstrap.instance_id);
  const imageBytes = async item => (await api.media(bootstrap.instance_id, item.attachment, item.source_ref)).blob;
  inline = new InlineComposer({
    instanceId: bootstrap.instance_id, headerNote, sendHistory,
    oneDossierMode: () => singleDossier?.enabled === true,
    designAuthor: bootstrap.actor_kind === 'human' && topic.kind === 'topic' ? displayActor(bootstrap.actor) : null,
    designMentionPeople,
    notebook: { api, bootstrap, mayWrite: memoryAnswer?.reader_may_write === true, open: (id, options) => openNotebook(id, options),
      start: (scope, options) => notebookWindowsOf().start(scope, options),
      pages: () => panes.things.notebookPages(topicId), append: (id, job) => openedNotebook(id)?.appendNote(job) ?? notebookSheetOf().appendNote(id, job) },
    search: pencilSearchOptions(topic.workspace_id, topic.id),
    conversation: partner ? null : { api, bootstrap, workspaceId: topic.workspace_id, sourceTopicId: topic.id,
      replyRegistry: () => registry,
      ownsDraft: (p, editor) => registry?.ownsInlineDraft(p, editor),
      keepDraft: (p, editor) => registry?.keepInlineDraft(p, editor) },
    images: topicImages, imageBytes,
    actorLabel,
    admits: (p, editor) => registry?.isCurrent(p, editor),
    reach: recipientReach, addressable: addressPeople, seatEnded: actorSeatEnded, outsidePerson, outsideAudience: topicOutsideAudience,
    ...topicWritingCallbacks(),
    captureCenterPost,
    pending: (_p, _editor, item) => {
      if (views.directMessages && _p === registry.inline) { views.directMessages.show(); return false; }
      const single = stackFeed?.singleDossierWorkflow?.view;
      if (!single?.enabled && !pendingSendCard(item.id)?.getClientRects().length) return false;
      if (item.sourceRef?.kind === 'topic' && single?.enabled) {
        dossierSends.set(item, { openCenter: captureCenterPost(item.topicId) });
      } else if (item.sourceRef?.kind === 'topic') {
        const gesture = readingGesture;
        dossierSends.set(item, (id, current) => {
          if (!current() || readingGesture !== gesture) return;
          const entry = messageEntries.get(id);
          if (!entry || !$('messages').contains(entry)) return;
          revealLanding(cardIn(entry));
          rememberListAnchor(true);
        });
      }
      keepPendingReplySource(item);
      return true;
    },
    settled: (editor, item) => timingCall(item && registry.sessions.get(editor.key)?.timingFor?.(item), 'endpoint', 'composer_settled'),
    pendingFocus: focusPendingSend,
    sent: (_p, result, current) => focusPendingSend(result, current),
    review: (editor, p, opener) => run(() => showVersions(editor, opener, p)),
    renderPending: () => paintSubmittedWriting(),
    retry: () => run(() => holdCardReplyRestores ? recoverTopicWriting() : retryInline()),
    people: whisperPeople, dossierWakeScope,
    composerClosed: () => {
      topicAgents?.day?.paintComposer();
      topicAgents?.page?.topicRoster?.paintFirst();
    },
    ...composerStarCallbacks(),
    recipientsPainted: names => { if (here?.conversation || answering.size) answeredBy(inline, $('inline-composer').querySelector('.audience'), names, Boolean(here?.conversation)); },
  });
  questionStates = new QuestionStates(topic.id); configureQuestionStates(questionStates);
  reader = new Reader({
    paintReceipt: (body, source) => paintDataSubjectLinks(body, source, { inReader: true }),
    paintDesign: (host, source) => paintReaderDesign(host, source),
    readDesign: (host, source, presentation) => readReaderDesign(host, source, presentation),
    paintPendingDesign: source => confirmedReaderDesignItems.get(source)?.paint?.(),
    images: topicImages, imageBytes, pageImage, notebookPictureMenu, displayRules, editableSource: editableReaderSource,
    cancelOpen: () => registry.cancelOpen(),
    noticeSurface: placeUpdateStatus,
    messageChanges: () => messageChanges, toggleMessageChanges,
    sourceRedrawn: () => { paintReaderThumb$(); noteRead(); },
    directTopic: id => Boolean(personPage?.dm && personPage.dm === id),
    cardSelection: card => menu?.passages.chosen(messageEntries.get(card.dataset.id)) ?? null,
    cardCopySelection: card => {
      const entry = messageEntries.get(card.dataset.id);
      return entry ? menu?.passages.selected(entry, { copy: true })?.text ?? menu?.passages.copied(entry) : null;
    },
    actorName: displayActor,
    openOutside: (source, opener) => run(() => showOutsideAgentCard(source.author_id ?? source.author, source.topic_id, opener)),
    observeActorHistory: source => rememberActorHistory(historicalActors, source),
    actorLabel,
    admits: (p, editor) => registry?.isCurrent(p, editor),
    writes: (p, editor) => registry?.isWritable(p, editor),
    closing: p => registry?.isClosing(p),
    reach: recipientReach, addressable: addressPeople, seatEnded: actorSeatEnded, outsidePerson, outsideAudience: topicOutsideAudience,
    revisionOffer, dossierWakeScope,
    retrySource: () => run(retrySource),
    uploads: editor => registry?.sessionFor(editor).uploads,
    edit: editor => run(() => { if (registry.isWritable(reader.presentation, editor)) return registry.edited(editor); }), status: editor => registry.status(editor),
    sign: editor => registry.saveSign(editor).state, savedAt: editor => registry.savedTime(editor),
    mode: mode => {
      const cancelled = Boolean(registry.pendingOpen);
      reader.presentation = registry.setMode(mode); changed(reader.editor); retainRevisionTargets();
      if (cancelled) reader.notice('Stayed on this message; opening the other message was cancelled.');
    },
    // A note that could not be saved says so in the Reader, beside its writing.
    saveNote: editor => registry.saveNote(editor).catch(error => { reader.notice(error); return null; }),
    paintReplyTarget: paintComposerTarget, checkReplyTarget,
    send: (editor, options) => {
      const presentation = reader.presentation;
      addressPrivateWriting(editor);
      const sending = registry.send(editor, { ...options, presentation, timing: beginTiming('send') });
      const onAnswer = presentation?.onCoverWaitAnswer;
      const item = onAnswer && editor.submissions.find(entry => entry.status === 'preparing' && !entry.detached);
      if (item) writtenCoverWaits.set(item, onAnswer);
      return sending;
    },
    settled: (editor, item) => timingCall(item && registry.sessions.get(editor.key)?.timingFor?.(item), 'endpoint', 'composer_settled'),
    pending: handoffReaderSend,
    sent: (p, result, current) => cardReplies?.readerSent(p, result, current),
    close: async (_sessions, reason, answer) => {
      const p = reader.presentation;
      try {
        if (!await registry.close(p, { explicit: true, current: answer?.current })) return false;
        if (answer?.messageId) await landReaderAnswer(p, answer);
        if (reason === 'parent' && !p.sourceUnavailable && p.source.source_ref.kind === 'message' && p.source.topic_id === topic.id) {
          const source = p.source, id = source.source_ref.id, accessEpoch = listAccessEpoch;
          const current = () => accessEpoch === listAccessEpoch && !topicUnavailable && !registry.current;
          if (!await landOnMessage(id, { current, cardOnly: true, source }) && current()) {
            await openSource({ kind: 'message', id }, p.opener);
          }
        }
        return true;
      } catch (error) { if (reader.dialog.open) reader.notice(error); else status(error); return false; }
    },
    step: async direction => {
      const presentation = registry.current, neighbors = onPage(presentation, presentation.core ?? await registry.neighbors(presentation));
      if (!registry.isCurrent(presentation)) return;
      const ref = direction < 0 ? neighbors?.previous : neighbors?.next;
      if (ref) await openSource(ref, presentation.opener);
    },
    destination: value => run(() => switchDestination(value)),
    destinations: (host, source, topicId) => offerConversation(host, source, topicId),
    place: topicId => conversationPlace(topicId),
    audiencePainted: topicId => paintReaderAudience(topicId),
    recipientsPainted: (names, topicId) => paintReaderAudience(topicId, names),
    reconcile: (editor, item) => run(() => registry.checkConfirmation(editor, item)),
    renderPending: () => paintSubmittedWriting(),
    recover: (editor, item) => run(() => showCorrection(editor, item, document.activeElement, reader.presentation)),
    error: error => reader.notice(error),
    paneClass: source => paneClass(source, bootstrap.actor, colorShown),
    dossierName: source => readerDossierName(source),
    dossierCover: source => readerDossierCover(source),
    resolvingQuestion: id => resolutions?.busy.has(id),
    resolveQuestion: id => run(async () => {
      try { await resolutions.resolve(id); }
      finally { if (registry.current?.source?.source_ref?.id === id) reader.paintOrigin(registry.current.source); }
    }),
    answerCompletion: readerAnswerCompletion,
    foldMessage: foldReaderMessage,
    starredFoldDrag: source => source && source === readerMessage() ? stackFeed?.starredDrag(readerFeedItem(), reader) : null,
    clearStarredFold: () => stackFeed?.starredFoldFeedback?.clear(),
    people: whisperPeople, actor: () => bootstrap.actor,
  });
  // The Reader's ⋯ offers Wide or Stacked only where the window can choose, so
  // a window that crosses a phone's width shows or hides it again.
  reader.narrow.addEventListener('change', paintReaderMark);
  registry = new EditorRegistry({ api, bootstrap, journal, present, changed,
    observedReplyCommit: () => live?.state === 'live' ? live.seq : null,
    published: (editor, item, timing) => {
      sendHistory.confirmed(item);
      const answered = writtenCoverWaits.get(item);
      writtenCoverWaits.delete(item);
      answered?.(item.receipt?.result);
      placeSubmittedWriting(editor, item).then(placed => {
        if (placed) { timingCall(timing, 'endpoint', 'send_canonical_dom'); timingCall(timing, 'finish'); }
        else timingCall(timing, 'finish', 'incomplete', 'retired');
        forYouWindow?.syncPoppedOut();
      });
      if (inline.editor === editor) inline.published(item);
      cardReplies?.published(editor, item);
      if (personPage && item.status === 'confirmed' && !retired) personPage.refresh();
      if (item.status === 'confirmed' && !item.detached && editor.sourceRef.kind === 'message' &&
          topicAgents?.day?.containsOpeningReply(editor.sourceRef.id)) {
        void topicAgents.refresh?.afterAction().catch(() => {});
      }
      mentionNotices?.published(editor, item);
      forYouWindow?.syncPoppedOut();
      forYouWindow?.refresh(0);
    },
    activity: () => { inline.paintStatus(); reader.paintStatus(); cardReplies?.paint(); },
    closed: presentation => {
      if (reader.presentation === presentation) { reader.finishClose?.(); revokeMedia(); views.retain(null, null); }
      cardReplies?.readerClosed(presentation); cardReplies?.paint();
      messageWindows?.writingChanged(presentation?.source?.source_ref?.id);
      noteRead();
    } });
  mentionNotices = new MentionNotices({ personChoice, host: $('page-notices'), api, instanceId: bootstrap.instance_id,
    authority: () => registry.runtime.current, current: () => !retired && !registry.disposed && !authorityReviewPending() });
  cardReplies = new CardReplies({ template: $('inline-composer'), registry, topic: () => topic,
    replyHost: id => messageWindows?.replyHost(id),
    mount: paint => savedDossierHold ? keepListAnchor(paint) : paint(),
    holdSend: paint => keepListAnchor(paint, null, { incoming: true, closingWriting: true }),
    callbacks: { ...inline.callbacks, notebook: null, recipientsPainted: null, retry: retryCard,
      captureDossierSend, sent: focusPendingSend }, offer: offerAuthor, discover, say: status,
    changed: id => {
      messageWindows?.writingChanged(id);
      if (id && messageWindows?.isMoved(id)) messageWindows.sync();
      forYouWindow?.replyChanged(id);
      const feed = stackFeed;
      if (feed?.singleDossierWorkflow?.view.enabled) openDossiers?.syncDossierRow(id);
      // The Fold action arranges immediately after keeping its draft. Other
      // composer closes reapply the saved fold before the next paint.
      if (feed?.state.writing.has(id)) requestAnimationFrame(() => {
        if (!retired && feed === stackFeed && feed.state.writing.has(id)) feed.arrange();
      });
    } });
  registry.cleanup.resumeListeners.add(rechecked);
  // A confirmed read on an unread arrival refreshes the current rail even
  // when the usual change pass is queued behind background draft recovery.
  const refreshOpeningUnread = receipt => {
    if (!partner && atUnread && !retired && registry.inline?.editors.reply.openingRecovery === 'checking' &&
        receipt?.recorded && receipt.status === 'committed' && receipt.result?.topic_id === topicId)
      run(() => topicRail.load());
  };
  // After any recorded answer to a mark, this page shows what Core now holds,
  // with or without the live stream.
  marks = new Marks({ api, instanceId: bootstrap.instance_id, authority: () => registry.runtime.current, cancelOpen: () => registry.cancelOpen(),
    recorded: receipt => {
      if (receipt?.result?.changed === true) refreshOpeningUnread(receipt);
      attention?.refresh();
      if (commitReload) run(() => commitReload(receipt?.status !== 'committed'));
    } });
  marks.listen(paintMarks);
  // With a stream, followCommits owns the full return-to-view pass.
  if (!live) document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') run(() => loadMarks('visibility'));
  });
  const reactionPage = shell.page, reactionRegistry = registry;
  const refreshReactionViews = () => {
    forYouWindow?.syncPoppedOut(); forYouWindow?.refresh(0); attention?.refresh();
    if (commitReload) run(commitReload);
  };
  reactions = new Reactions({ api, instanceId: bootstrap.instance_id, viewer: bootstrap.actor, doc: document, authority: () => reactionRegistry.runtime.current,
    current: () => !retired && shell.page === reactionPage && !reactionRegistry.disposed,
    changed: (id, timing, endpoint) => paintThumbMessage(id, true, timing, endpoint),
    learned: (answer, kind, timing) => {
      const source = registry.current?.source;
      if (source?.source_ref?.id === answer.message_id) Object.assign(source, { reactions: answer.reactions, go_ahead: answer.go_ahead });
      if (learnReactions(views.messages, answer)) {
        if (kind === 'message.answer') paintViews('reactions'); else paintThumbMessage(answer.message_id, false);
      } else if (source?.source_ref?.id === answer.message_id) paintReaderThumb$();
    },
    // A 👍 or an answer that cleared the person's mark on its message: the card, its pill and the marks line read so at once.
    cleared: (result, kind) => {
      const quiet = kind === 'message.thumb';
      const changed = marks.learn(result.message_id, result.mark_revision, { topicId: result.topic_id, seq: result.seq }, quiet);
      if (!quiet || !changed) return;
      const entry = messageEntries.get(result.message_id), item = feedMessages().get(result.message_id);
      if (entry && item) {
        const card = cardIn(entry);
        paintCardAuthor(card.querySelector('.message-author'), item);
        paintFold(entry, marks.state(item.id)?.marked === true);
      }
      const count = marks.marked(topic.id).length;
      $('topic-marks-words').textContent = marksWords(count); $('topic-marks').hidden = !count || topicUnavailable;
      paintReaderMark();
    },
    committed: learnForYouThumb,
    recorded: refreshReactionViews,
    resolved: (_id, origin) => {
      refreshAnswerCover(origin);
      freshness?.invalidate('acts', 0, true); freshness?.request();
      refreshReactionViews();
    }, reading: id => reading('reaction:' + id) });
  const askChoices = new AskChoices({ api, instanceId: bootstrap.instance_id, human: bootstrap.actor_kind === 'human',
    authority: () => reactionRegistry.runtime.current,
    removed: id => questionStates.removed.has(id),
    doneFiling: addDoneFiling,
    choiceFollowUp: wikiChoiceFollowUp,
    prepareArchive: (row, group, current) => stackFeed?.prepareDoneChoice(row.ask_id, group, current),
    current: () => !retired && shell.page === reactionPage && !reactionRegistry.disposed && !authorityReviewPending(),
    refresh: () => { forYouWindow?.syncPoppedOut(); forYouWindow?.refresh(0); freshness?.invalidate('acts', 0, true); freshness?.request(); attention?.refresh(); if (commitReload) run(commitReload); },
    other: (row, opener, drafted) => run(() => replyToChoice(row, opener, null, drafted)) });
  configureAskChoices(() => askChoices);
  const withdrawalPage = shell.page;
  withdrawals = new Withdrawals({ api, instanceId: bootstrap.instance_id, authority: () => registry.runtime.current,
    current: () => shell.page === withdrawalPage, learned: result => {
      learnQuestionWithdrawal(result);
      if (views?.topic && stackFeed?.state) views.paint('acts');
      paintReaderTitle();
    },
    say: removalNotice,
    recorded: () => { forYouWindow?.syncPoppedOut(); forYouWindow?.refresh(0); attention?.refresh(); if (commitReload) run(commitReload); } });
  removals = new Removals({ api, instanceId: bootstrap.instance_id, authority: () => registry.runtime.current,
    current: () => shell.page === withdrawalPage, learned: learnMessageRemoval, refresh: item => {
      const held = feedMessages().get(item.id), source = registry.current?.source;
      if (held && !held.removal) held.removal_action = item.removal_action;
      if (source?.source_ref?.kind === 'message' && source.source_ref.id === item.id && !source.removal)
        source.removal_action = item.removal_action;
      menu?.paint();
    },
    say: removalNotice,
    recorded: () => { forYouWindow?.syncPoppedOut(); forYouWindow?.refresh(0); attention?.refresh(); if (commitReload) run(commitReload); } });
  resolutions = new Resolutions({ api, instanceId: bootstrap.instance_id, authority: () => registry.runtime.current,
    current: () => shell.page === withdrawalPage, learned: result => {
      learnQuestionState(result);
      // A confirmed local receipt paints the loaded view immediately. Remote
      // changes instead invalidate acts and follow the ordinary refresh path.
      if (views?.topic && stackFeed?.state) views.paint('acts');
      paintReaderTitle();
    },
    say: (words, id) => { if (reader.dialog.open && registry.current?.source?.source_ref?.id === id) { reader.notice(words); reader.paintOrigin(registry.current.source); } },
    recorded: () => { forYouWindow?.syncPoppedOut(); forYouWindow?.refresh(0); attention?.refresh(); if (commitReload) run(commitReload); } });
  mountFeedFences($('messages'));
  watchReadingIntent(document);
  if (!partner) {
    keepLineRoom($('main'), $('messages'));
    watchListAnchor();
  }
  const layer = $('message-windows');
  if (layer && dossierPaging) {
    const windowTopic = topic.id, windowViews = views;
    const current = () => document.body.dataset.ready === 'true' && !retired && !topicUnavailable && !registry.disposed &&
      !authorityReviewPending() && !shell.peopleFenced && views === windowViews && topic?.id === windowTopic &&
      !$('messages').hidden && !$('messages').inert;
    messageWindows = new MessageWindows({
      layer, list: $('messages'), instanceId: bootstrap.instance_id, viewer: bootstrap.actor, topicId: windowTopic, current,
      messages: feedMessages, entry: id => messageEntries.get(id),
      materialize: item => {
        const entry = messageEntries.get(item.id);
        return entry && messageCards.setShown(entry, item, true, feedMessages());
      },
      layout: () => keepListAnchor(() => {
        feedOf().arrange();
        if (hasPendingSendCards($('messages'))) paintSubmittedWriting();
      }), nameOf: displayActor, unread: dossierForYou,
      writing: id => Boolean(cardReplies.shown(id) || messageEdit?.id === id || stackState($('messages')).on?.writingSource?.(id)),
      more: (id, button) => { const item = feedMessages().get(id); if (current() && item) openWindowMenu(item, button); },
      update: (item, existing, windowStatus) => current() && !topic.archived && !outcomeReached
        ? messageWindowUpdate(document, item, { ...updateContext(item.topic_id), windowStatus }, existing) : null,
      reply: (id, card) => { if (current()) run(() => replyInCard(id, card)); },
      expand: (card, item, current, height) => cardScroll.inWindow(card, item, current, height),
      paintThumb: (host, item) => {
        paintReactions(host, item, bootstrap.actor, bootstrap.actor_kind, document,
          reactions?.pending.get(item.id) ?? null, { currentOnly: true, nameOf: displayActor });
        paintMessageEmoji(host, item, bootstrap.actor,
          emojiControls(id => host.isConnected && current() ? feedMessages().get(id) : null, status));
        host.parentElement.hidden = item.author_id === bootstrap.actor &&
          !host.querySelector('[data-thumb-chip], .reaction-pending, .message-emoji:not([hidden])');
      },
      thumb: entry => menu?.act('thumb', entry),
      placeReply: id => cardReplies.place(id), moving: forgetReadEntry, returned: id => {
        const entry = messageEntries.get(id);
        if (entry?.isConnected && views.messages.has(id)) observeReadEntry(entry);
        if (!stackFeed?.actsOf(id)?.folded) stackFeed?.state.peeked.add(id);
      }, shown: id => cardIn(messageEntries.get(id)), read: noteRead,
      earlier: dossier => windowViews.dossierPaging.replies.get(dossier),
      load: ({ id, dossier, cursor, named, namedIds, stopAt, keepPage, batch, current: stillOpen }) => {
        if (!current() || !stillOpen()) return;
        const before = cursor ?? windowViews.dossierPaging.replies.get(dossier);
        if (!named && before === null) return;
        return loadDossierMembers(dossier, before ?? null, named ? namedIds ?? id : null, stillOpen,
          { background: true, pin: id, stopAt, keepPage, batch });
      },
      notice: status,
      windowsChanged: () => forYouWindow?.syncPoppedOut(),
      dossierWindowChanged: root => { if (current()) openDossiers?.syncDossierRow(root); },
      openDossier: id => { if (current()) run(() => jumpOpenDossier(id, current)); },
      markDossierDone: (id, target) => current() && stackFeed?.markPanelDone(feedMessages().get(id), target),
      coverUpdate: (cover, existing, windowStatus) =>
        refreshControl(document, cover, { nameOf: displayActor, topicId: windowTopic, windowStatus }, existing),
      paintAuthor: (card, item) => {
        placeDesignedCard(card);
        paintCardAuthor(card.querySelector(':scope > .message-author'), item);
      },
      paintFold: (entry, item) => {
        const feed = feedOf(), card = cardIn(entry);
        const shown = { ...item, acts: feed.actsOf(item.id, item) };
        const starred = String(Boolean(shown.acts?.starred));
        if (card.dataset.starred !== starred) card.dataset.starred = starred;
        feed.paintStar(card.querySelector(':scope > .message-author'), shown);
        const folded = !cardReplies.shown(item.id) && messageEdit?.id !== item.id &&
          rowFolded(shown, { peeked: each => feed.state.peeked.has(each.id) });
        paintFloatingFolded(entry, shown, folded, {
          nameOf: id => id === bootstrap.actor ? 'You' : displayActor(id),
          doc: document,
        });
        feed.paintFoldedThumb(card, shown);
      },
      starMessage: id => {
        const item = feedMessages().get(id);
        if (current() && item) feedOf().star(item);
      },
      messageStarred: item => Boolean(feedOf().actsOf(item.id, item).starred),
      foldMessage: (id, options) => {
        const item = feedMessages().get(id);
        if (current() && item) return feedOf().toggleFold(item, options);
      },
      peekMessage: id => {
        if (stackFeed?.actsOf(id)?.folded && !stackFeed.state.peeked.has(id)) {
          stackFeed.state.peeked.add(id);
          messageWindows?.sync();
        }
      },
      starredFoldDrag: (id, card) => {
        const item = feedMessages().get(id);
        return current() && item ? feedOf().starredDrag(item, null, card) : null;
      },
      clearStarredFold: scope => {
        const row = stackFeed?.starredFoldFeedback?.active?.row;
        if (row && (!scope || scope.contains(row))) stackFeed.starredFoldFeedback.clear();
      },
      undo: () => current() && Boolean(stackFeed?.undo()),
      paintAgentPill: wireWindowAgentPill,
      closeAgentCard: closeWindowAgentCard,
    });
    const windows = messageWindows;
    windows.createCross = () => import('./cross-topic-dossiers.mjs').then(({ CrossTopicDossiers }) => new CrossTopicDossiers({
      api, bootstrap, live: () => live, current, nameOf: displayActor, colorOf: colorShown,
      navigate: (target, title, opener) => run(() => openDestination(target, title, opener)),
      close: key => windows.close(key), resize: index => windows.size(index),
      scheduleReading: () => windows.scheduleReading(),
      inside: {
        displayRules,
        marked: item => Number(item.mark_revision ?? 0) % 2 === 1,
        onScreen,
        canRead: () => current() && !readingStopped && !registry.current && !reader.dialog.open &&
          document.visibilityState === 'visible' && document.hasFocus() && !document.querySelector('dialog:modal'),
        seen: item => readThrough.seenMessage(item.topic_id, { id: item.id, seq: item.seq, revision: revisionOf(item) }),
        paintThumb: (host, item) => paintReactions(host, item, bootstrap.actor, bootstrap.actor_kind, document,
          reactions?.pending.get(item.id) ?? null, { currentOnly: true, nameOf: displayActor }),
        thumb: (item, still, paint, refresh) => run(async () => {
          if (!still() || reactions.busy.has(item.id)) return;
          try {
            const pending = thumbMessage(item, !thumbed(item, bootstrap.actor));
            paint();
            if ((await pending)?.status === 'committed' && still()) refresh();
          } finally { if (still()) paint(); }
        }),
        retire() {},
      },
    }));
    layer.addEventListener('contextmenu', messageContextMenu);
    window.addEventListener('pagehide', () => { closeWindowAgentCard(); messageWindows?.dispose(); }, { once: true });
  }
  cardScroll = new CardScroll({ read: async (id, readClass) => checkedView(await api.view('source', { source_ref: { kind: 'message', id } }, { readClass }), bootstrap.instance_id), press: pressHold, displayRules, changes: messageChanges, changed: (card, item) => {
      paintCardAuthor(card.querySelector(':scope > .message-author'), item);
      if (card.dataset?.designed) paintFeedDesign(card, item);
      if (card.dataset.dossierEnd === 'true' && menu) menu.paintCardTools(card, menu.cardToolState(card, item));
    },
    editableCode: item => mayEdit(item, editRights()),
    hold: paint => keepListAnchor(paint, null, { incoming: true }) });
  cardScroll.watchCovers(document);
  const act = work => run(async () => { try { await work; } finally { paintViews('reactions'); } });
  // ⌘C on a lit message: its words as written, the words the Reader's ⇧⌘C
  // copies; a cut-off card's whole message, read from its source (lighting it
  // reads it, so it is usually here already; when that read has not come, the
  // copy reads it as the person's act, never behind the background lane).
  // Nothing is said when it is copied, as in the Reader; a refusal says how
  // else to copy.
  const copyMessage = (item, words) => {
    // A passage lit on the card: its words, as Return would quote them.
    if (words !== undefined) { copyText(words).then(copiedWords); return; }
    const known = item.preview ? cardScroll.known(item.id) : item.body;
    const copied = known !== undefined ? copyText(known) : cardScroll.whole(item.id, 'foreground').then(body => copyText(body), () => false);
    copied.then(copiedWords);
  };
  const coverQuoteHost = $('reader-cover');
  const agentDayQuoteHost = $('team-page');
  installCoverQuote({ host: $('messages'), floatingHost: dossierPaging ? $('message-windows') : null,
    readerHost: coverQuoteHost, agentDayHost: agentDayQuoteHost, template: $('quote-selection'),
    available: (source, surface) => {
      if (!coverActionAvailable(topic?.id) || !topic) return false;
      if (surface === agentDayQuoteHost) {
        const day = topicAgents?.day;
        if (!day?.current() || !inline.agentDay || inline.state().readOnly) return false;
        const cover = source && (day.waiting.rows.get(source.id) ?? day.working.rows.get(source.id));
        return !source || cover?.topic_id === topic.id;
      }
      return surface === coverQuoteHost ? reader.dialog.open && registry.current?.source?.topic_id === topic.id &&
        !registry.current.sourceUnavailable && (!source || source.id === reader.coverDossier)
        : !registry.current && (!source || messageEntries.has(source.id));
    },
    copy: words => copyText(words).then(copiedWords),
    quote: (quote, { fromReader, fromAgentDay, fromReturn, chartWords }) => run(async () => {
      if (fromAgentDay) return inline.appendQuote(quote, inline.presentation, chartWords, {
        coverLink: messageLink(topic.id, quote.source.id),
      });
      const id = quote.source.id, shownTopic = topic, access = listAccessEpoch, request = opening;
      const current = () => topic === shownTopic && coverActionAvailable(shownTopic.id) &&
        listAccessEpoch === access && opening === request;
      if (fromReader) {
        if (!fromReturn && !messageEntries.has(id)) return;
        await reader.close();
        if (reader.dialog.open || registry.current || !current()) return;
        if (!messageEntries.has(id) && (!fromReturn || !await landOnMessage(id, { current, dossier: true }))) return;
        if (registry.current || !current()) return;
      }
      const entry = messageEntries.get(id);
      const p = await replyInCard(id, entry && cardIn(entry));
      if (!p || !current() || !registry.isCurrent(p) || p.sourceUnavailable ||
          p.source?.source_ref?.id !== id || p.source.topic_id !== shownTopic.id) return;
      cardReplies.surface(p)?.appendQuote(quote, p, chartWords);
    }) });
  new DossierSelectionQuote({ host: $('messages'), template: $('quote-selection'),
    entryOf: target => menu?.entryOf(target), selected: entry => menu?.passages.selected(entry),
    eligible: (id, entry) => !retired && !topicUnavailable && !authorityReviewPending() && !registry.disposed &&
      !freshness?.stopped && views.messages.has(id) && messageEntries.get(id) === entry && drawn($('messages'), id),
    quote: (id, card, chosen) => run(() => replyMessage(id, card, chosen)) });
  menu = new MessageMenu({ host: $('messages'), feedTop: readingFeedTop, nameOf: displayActor, cardLayer: messageWindows?.layer, acted: clearVisitNew, item: id => feedMessages().get(id), viewer: bootstrap.actor, kind: bootstrap.actor_kind,
    pending: id => reactions?.pending.get(id) ?? null,
    pinChoices: (item, card) => topicUnavailable ? [] : cardMenuActs(item, stackFeed?.pinItems?.(item) ?? [], card),
    keepChoice: item => {
      if (topicUnavailable || item.topic_id !== topic?.id || holdCardReplyRestores) return null;
      const feed = stackFeed, stack = feed?.stackFor(item.id);
      // Notice placement belongs to Dossier and Archive, including pending retries.
      if (!stack || feed.noticePage?.roots.has(item.id)) return null;
      // Even a standalone Ask has a root id and an automatic cover.
      // Count the dossier's earlier pages as well as its visible replies.
      const head = item.id === stack.dossier && Boolean(stack.replies.length || feed.earlierReplies?.(stack.dossier));
      if (singleDossier?.enabled && singleDossier.root === stack.dossier)
        return { head, putAway: true, act: () => feed.putDossierAway(stack.dossier) };
      return feed.canKeepDossier(stack) ? { head, act: () => feed.keepDossier(stack) } : null;
    },
    canPopOut: item => messageWindows?.canPop(item),
    popOut: id => messageWindows?.popOut(id),
    paintWindowReaction: id => messageWindows?.paintReaction(id),
    emoji: emojiControls(id => !retired && !topicUnavailable && feedMessages().get(id),
      (error, anchor) => noteAt(anchor, error.message)),
    editChoice: (item, card) => {
      const edit = messageEditChoice(item, card);
      if (edit) return cardMenuActs(item, [edit], card)[0];
    },
    updateChoice: (item, card) => {
      if (topicUnavailable || outcomeReached) return null;
      const update = updateMenuItem(document, item, updateContext(item.topic_id));
      return update && cardMenuActs(item, [update], card)[0];
    },
    navigate: () => releaseTopArrivals(),
    reply: (id, card) => run(() => replyMessage(id, card)),
    inlineReply: (id, card) => run(() => replyInCard(id, card, undefined, replyPill(card))),
    quote: (id, card, chosen) => run(() => replyMessage(id, card, chosen)),
    // A thumbs-up on a reply deals with its stack up to it (stack-feed.mjs).
    // What Theseus answered without taking a card's 👍 or answer is said with its card (stack-feed.mjs notTaken).
    thumb: (item, on) => {
      const closeReply = on && cardReplies.captureEmpty(item.id);
      return run(async () => {
        const receipt = await thumbMessage(item, on, cardSaid('message.thumb', item, { thumbed: on }, 'reaction:' + item.id));
        if (on && receipt?.status === 'committed') {
          if (closeReply && closeReply()) stackFeed?.arrange();
          stackFeed?.thumbed(item);
        }
        return receipt;
      });
    },
    answer: (item, answer) => act(reactions.answer(item, answer, cardSaid('message.answer', item, { answer }, 'reaction:' + item.id))),
    // A bare card has no separate dossier tab. Keep its byline menu on the
    // visible button so closing it restores focus to the same place.
    more: (item, anchor) => menu.bylineTools(menu.lit) ? openTopicDossierMenu(item, anchor) : openMessageMore(item, anchor),
    copy: copyMessage,
    expand: (card, item, intent) => cardScroll.expand(card, item, undefined, { intent }),
    // The reaction row's Show all uses the same whole-message action as ⋯.
    clipped: (card, item) => Boolean(cardScroll?.clipped(card, item)),
    showFull: (card, item) => run(() => cardScroll.showFull(card, item)) });
  // The Reader's 👍 is a reply of one thumb, whether the reply is its quiet
  // line or being written: once Core holds it the Reader closes, as after
  // Send, keeping what the reply holds. Refused, or taken back, it stays.
  $('thumb-source').onclick = () => thumbFromReader();
  pageReads = new PageReads({ recorded: () => { if (commitReload) run(commitReload); }, send: (id, revision) => {
    const { authority_id, authority_epoch } = registry.runtime.current;
    return api.command({ v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(), kind: 'memory.read',
      target: { item_id: id }, expected: { authority: { authority_id, authority_epoch } }, args: { revision } });
  } });
  $('mark-unread').onclick = () => run(toggleMark);
  $('add-to-pipeline').onclick = () => (pipelineAddFor === null ? openPipelineAdd() : closePipelineAdd(true));
  menu.copyChoice = messageCopyChoice;
  reader.copyMenuWords = readerCopyChoice;
  const readerMore = $('reader-menu');
  // A touch press can clear the Reader's browser selection before click.
  readerMore.addEventListener('pointerdown', () => {
    const presentation = registry.current;
    readerCopyHeld = {
      presentation, source: presentation?.source,
      selection: clipboardSelection(reader.sourceBody, () => reader.copiedPassage()),
    };
  }, true);
  for (const kind of ['pointercancel', 'keydown']) readerMore.addEventListener(kind, () => { readerCopyHeld = null; });
  readerMore.onclick = () => openReaderMenu();
  const readerDoor = $('reader');
  readerDoor.addEventListener('keydown', event => {
    if (!readerDoor.open || reader.editing || reader.pendingSource || event.target.closest('dialog, [role="dialog"], [role="menu"]') !== readerDoor) return;
    const action = readerMessageKey(event);
    if (!action || !readerMessage()) return;
    event.preventDefault();
    if (event.repeat) return;
    if (action === 'File to wiki…') return fileFromReader(registry.current);
    const fold = readerMessageMenuItems(registry.current).find(choice => choice.key === 'fold');
    if (fold && !fold.disabled) fold.act();
  }, true);
  const readerMenuHost = target => target.closest('[data-attachment-menu], a, button, input, textarea, select, [contenteditable]') ? null : target.closest('.dossier-cover, #source-body');
  const cancelReaderHold = menuDoor(readerDoor, readerMenuHost, (host, at) => openReaderMenuAt(at, host), { context: false });
  readerDoor.addEventListener('contextmenu', event => {
    const host = readerMenuHost(event.target);
    if (!host || event.defaultPrevented || window.getSelection()?.isCollapsed === false) return;
    event.preventDefault();
    openReaderMenuAt({ x: event.clientX, y: event.clientY }, host);
  });
  window.addEventListener('pagehide', cancelReaderHold);
  $('reader-star').onclick = () => starFromReader();
  $('reader-aside').onclick = () => asideFromReader();
  const cancelDossierHold = menuDoor($('messages'), target => {
    if (target.closest('.dm-bubble') && target.closest('button,video,summary,.message-edit-in-card,[data-dm-unavailable]')) return null;
    if (target.closest('[data-thumb-chip], [data-attachment-menu], a, input, textarea, select, [contenteditable]')) return null;
    const section = target.closest('.reply-stack');
    if (section?.parentElement === $('messages') && (target === section || target.closest('.stack-head, .stack-frame-head, .stack-toggle'))) return section;
    return target.closest('.dossier-cover') ?? entryOf($('messages'), target);
  }, (target, at) => messageContextMenu({ target, clientX: at?.x ?? 0, clientY: at?.y ?? 0, preventDefault() {} }), { context: false, guardSheetRelease: $('messages').dataset?.direct !== undefined });
  $('messages').addEventListener('contextmenu', messageContextMenu);
  window.addEventListener('pagehide', cancelDossierHold);
  $('start-from-message').setAttribute('aria-expanded', 'false');
  $('start-from-message').onclick = () => openStartLine();
  $('read-mark').onclick = () => run(() => {
    const next = marks.marked(topic.id)[0];
    if (next) return openSource({ kind: 'message', id: next.messageId }, $('read-mark'), marks.capture(next.messageId));
  });
  document.addEventListener('keydown', dossierMenuShortcut);
  // Escape before the Reader shows cancels the open under way.
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !reader.dialog.open && !review.open && registry.cancelOpen()) event.preventDefault();
  });
  readThrough = new ReadThrough({ send: (topicId, from, seq, versions) => {
    const { authority_id, authority_epoch } = bootstrap.authority;
    return api.command({ v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(), kind: 'topic.read_through',
      target: { topic_id: topicId }, expected: { authority: { authority_id, authority_epoch } },
      args: sightingArgs(from, seq, versions) }).then(receipt => {
      if (receipt?.result?.acknowledged > 0) {
        refreshOpeningUnread(receipt);
        readThrough.pinsChanged?.();
        if (receipt.result.topic_id === topic?.id || topicKnowledge) {
          if (views?.dossierPaging?.counts?.knowledge_unread || topicKnowledge) refreshDossierCounts();
          if (topicKnowledge && freshness) {
            freshness.invalidate('wiki_discussions', 0, true);
            void freshness.request({ changes: false });
          }
        }
      }
      return receipt;
    });
  } });
  cardObserver = new IntersectionObserver(cardsSeen(halfShown, entry => entry.isIntersecting && entry.intersectionRatio >= 0.5), { threshold: [0, 0.5] });
  middleObserver = new IntersectionObserver(cardsSeen(atMiddle, entry => entry.isIntersecting), { rootMargin: '-50% 0px -50% 0px', threshold: 0 });
  document.addEventListener('visibilitychange', noteRead);
  // Back on the page, a stack dealt with folds, where it is not in front of the person.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') stackFeed?.cameBack(inView); });
  window.addEventListener('focus', noteRead);
  document.addEventListener('visibilitychange', notePageRead);
  window.addEventListener('focus', notePageRead);
  topicNavigation = new TopicNavigation({ registry, current: route,
    beforeLeave: async (...args) => {
      if (topicKnowledge?.canLeave() === false)
        throw Error('Keep your Wiki reply open until your writing and images are saved.');
      if (retiringWikiWriters.size &&
          (await Promise.all([...retiringWikiWriters.keys()].map(keepRetiringWikiWriter))).some(saved => !saved))
        throw Error('Keep this page open until your Wiki reply can be saved.');
      return keepNotebookRenames(...args);
    },
    sending: () => retiringWikiWriters.size > 0 || topicKnowledge?.activeDiscussions?.unprotected,
    navigateTarget: (target, still, title, started, opening) =>
      navigateDestination(target, still, title, started, opening, () => marks.leave()) });
  const place = dossierPaging ? dossierPlace() : null;
  const hasSavedPlace = typeof place?.root === 'string' && Number.isFinite(place.offset);
  holdCardReplyRestores = true;
  $('messages').inert = true;
  $('messages').setAttribute('aria-busy', 'true');
  // Rail reads can fill their normal panels while the topic's actions wait.
  $('things').inert = true;
  // Every ordinary topic row, including the conversation; Build topics stay
  // in the right rail (item 297).
  // A followed outline is the shared owner; without one, this page owns its list.
  topicRail = (partner ? null : shell.outline?.topicsFor(bootstrap, topicWithWaitCounts(topic), pageMax())) ?? new TopicRail({ reader: bootstrap.actor, nameOf: displayActor, pageMax: pageMax(), pages: new TopicPages(bootstrap.instance_id, topic.workspace_id, topicWithWaitCounts(topic), 'active', true),
    titleLimit: bootstrap.limits?.topic_list_title_chars, host: $('topics'), more: $('more-topics'), retry: $('retry-topics'), message: $('topics-status'), key: $('topics-key'), ...topicFolds(),
    denied: error => readFailure(error).kind === 'forbidden',
    read: async (args, openingTrigger) => {
      if (authorityReviewPending()) throw Error('The runtime changed. Review saved writing before reloading.');
      const answer = checkedView(await readTopicList((name, query) => railListView(name, query, openingTrigger), args), bootstrap.instance_id);
      if (registry.disposed || authorityReviewPending()) throw Error('The runtime changed. Reload after reviewing saved writing.');
      return answer;
    },
    compose: (item, opener) => composeFromTopic(pencilTarget({ id: topic.workspace_id, title: here.title }, item), opener),
    open: (id, title, message, at) => openDestination(topicTarget(id, message, at), title),
    // The standalone list reports its initial read just as before.
    updated: () => { $('topic-navigation').dataset.listed = ''; },
  });
  // The rail shows only this topic's outcome. A message's Add to pipeline
  // follows the Pipeline row's read.
  const pipeline = pipelineSection(topic.workspace_id, false, paintReaderMark); pipelineRow = pipeline.row;
  outcomeScope = new OutcomeScope({ workspaceId: topic.workspace_id, kind: 'topic', rail: document.querySelector('.rail'), home: $('outcomes-home'),
    attention, deferAttention: openingMessageLink, open: openDestination, sections: partner ? [] : [pipeline,
      { name: 'topics', node: $('topic-navigation'), load: openingTrigger => {
        const topics = topicRail.load(false, false, openingTrigger);
        // The outline delegates its current outcome's topic list to this owner.
        if (shell.outline) openTiming?.trackStarWork(topics);
        return topics;
      } }] });
  placeBrand(document.querySelector('.rail'));
  // The open topic's marks are the person's own, read by the person's scope
  // and paged; the open Reader's button follows them. The New line follows
  // what the person has read, here or anywhere else. The topic's own Notebook
  // pages' read state is read again too, so a page read since, here or
  // elsewhere, loses its light; and an outcome's page in the Reader is read
  // where it stands, so the Reader offers a revision made since.
  const recordedCurrent = () => !retired && shell.page === thisRun && !registry.disposed && !authorityReviewPending();
  let arrivingMessage = openingMessageLink;
  commitReload = recordedActionRefresh({ follow: followCommits, bootstrap, workspaceId: topic.workspace_id, topicId: topic.id,
    onMemoryStars: typeof observeOpenNotebookStars === 'function' ? observeOpenNotebookStars : null,
    checkpoints: checkpoint && actorCheckpoint ? { topic: checkpoint, actor: actorCheckpoint } : undefined,
    // A reserved foreground slot during link arrival does not invalidate a
    // scoped change window on a partitioned server. Keep its existing fallback
    // for a server refusal, and keep legacy admission unchanged.
    read: async (name, args) => checkedView(await registry.cleanup.read(options => api.view(name, args, options),
      false, arrivingMessage ? recordedCurrent : null), bootstrap.instance_id),
    binding: () => ({ ...bootstrap, authority: registry.runtime.current }),
    current: recordedCurrent,
    shown: () => registry.current?.source?.source_ref?.kind === 'memory',
    hasConversation: () => here?.view !== null || here?.conversation === true,
    owners: { sections: (dirty, openingTrigger) => {
      if (topic.kind === 'conversation' && singleDossier?.wheelhouse?.visit?.feed) singleDossier.wheelhouse.refresh();
      return outcomeScope.load(dirty, openingTrigger);
    }, conversation: loadConversation, marks: loadMarks,
      unread: loadUnread, read: loadReadState, shown: loadShownPage, wakes: () => wakeLights.load(),
      tagRows: () => stackFeed?.shelf?.tags?.refreshRows?.(views.unreadAt),
      participants: seatChanged => {
        if (seatChanged) return refreshSeatPeople();
        participantsPanel?.paint(); return true;
      } },
  });
  $('review-versions').onclick = () => run(() => showVersions(reader.editor, $('review-versions'), reader.presentation));
  outcomeScope.load();
  run(loadConversation);
  $('updates-retry').onclick = () => run(async () => {
    if (updateState?.kind === 'reconnect') {
      reconnectRetried = null;
      if (!await reconnect()) throw notAnswering();
      return;
    }
    if (updateState?.kind === 'authority') { const p = registry.interactive; if (p) await showVersions(p.editors[p.mode], $('updates-retry'), p); return; }
    if (registry.current?.sourceUnavailable || registry.current?.availabilityUnconfirmed || registry.inline?.editors.reply.unavailable || updateState?.kind === 'forbidden') freshness?.invalidate('availability', 0, true);
    await freshness?.request({ refresh: true, retry: true });
  });
  wakeOnPress($('messages'));
  if (partner) {
    views.directMessages = new DirectMessages({
      list:$('messages'), viewer:bootstrap.actor, entries:messageEntries, create:createBubble,
      remove: card => { dropCardDocuments(card); dropCardImages(card); forgetReadEntry(card); card.remove(); },
      current: () => !retired && !topicUnavailable && !registry.disposed && !authorityReviewPending(),
      older: () => listPage('messages', true),
      lookup: id => views.messages.get(id),
      locate: (id, current) => loadAnchoredMessagePage(id, { current, windowReadStart:views.windowKnowledge }),
      connect: (gap, forward) => readWindowGap(gap, false, forward),
      open: (id, card) => run(() => openMessageReader(id, card)),
      reply: (id, card, opener) => run(() => replyInCard(id, card, undefined, opener)),
      edit: id => mayEdit(views.messages.get(id), editRights()) && run(() => editMessageInCard(id)),
      more: (id, anchor) => {
        const item = views.messages.get(id);
        if (item) openMessageMore(item, anchor);
      }, failed,
    });
    olderFeed = views.directMessages;
    inline.dockDirect(views.directMessages.bottom, personPage.name ?? topic.title.split(' ')[0]);
  } else olderFeed = new OlderFeed({ feed: $('messages'),
    end: dossierPaging ? () => windowGapHost?.querySelector('[data-window-gap="dossiers"]') : null,
    ready: () => !retired && laidOut && !topicUnavailable && !registry.disposed &&
    document.visibilityState === 'visible' && !authorityReviewPending() &&
    (dossierPaging ? dossierPaging.cursor && !dossierPaging.flight && !dossierPaging.gapReadFailed : views.olderCursor !== null && !listLoads.has('messages')) &&
    !document.querySelector('dialog[open]:not(.notebook-docked)') && !document.querySelector('[role=menu]'),
    load: dossierPaging ? loadEarlierDossiers : loadOlderMessages, failed });
  window.addEventListener('beforeunload', () => marks.leave());
  shell.guard(() => registry.hasUnprotectedWriting || outcomeTitle?.hasUnprotectedWriting || coverAsks.unprotected ||
    topicKnowledge?.activeDiscussions?.unprotected || retiringWikiWriters.size > 0);
  shell.guard(() => topicAgents?.day?.inlineSetup?.holdsRetirement() || topicAgents?.cards?.holdsRetirement());
  // An edit open in the Reader sends nothing at unload (its hold lapses), and lets its Web Lock go.
  window.addEventListener('pagehide', () => { dropCardDocuments(); olderFeed?.dispose(); topicState?.dispose(); freshness?.dispose(); registry.dispose(); cardReplies?.dispose(); mentionNotices?.dispose(); journal?.close(); revokeMedia(); messageEdit?.writing?.close(); });
  const linkedFeed = openingMessageLink ? $('messages') : null;
  const linkedNotice = openingPeopleLink ? $('linked-message-opening') : null;
  const finishLinkedOpening = () => {
    if (!linkedFeed || !arrivingMessage) return;
    arrivingMessage = false;
    delete linkedFeed.dataset.openingLink;
    if (linkedNotice) linkedNotice.hidden = true;
    recordOpening();
    if (!retired && !shell.peopleFenced) attention.refresh('linked_reader');
    noteRead();
  };
  if (linkedFeed) linkedFeed.dataset.openingLink = 'true';
  if (linkedNotice) linkedNotice.hidden = false;
  if (singleDossier && typeof registerOneDossierWorkflow === 'function')
    registerOneDossierWorkflow(singleDossier);
  if (dossierPaging) admitDossierPage(messageAnswer, dossierPaging, true);
  else views.messagesPage(messageAnswer, { initial: true });
  if (memoryAnswer) views.memoryPage(memoryAnswer, { initial: true });
  if (messageAnswer.items?.length) openTiming?.cardsShown();
  if (openingBackground) {
    const release = openingBackground.release;
    if (openTiming?.firstCard) void openTiming.firstCard.then(release);
    else release();
  }
  // What is drawn above the messages after they paint, in their column: the
  // marks line ("1 marked unread · Read it") and, on a conversation page, its
  // Show row and header, which land with the conversation's first read. The
  // outcome rail never is: it sits beside the topic, or on a phone in the
  // drawer behind "☰ Topics" (rail-drawer.mjs). Cards count as seen once each
  // has had its first answer, read or refused (noteRead), so neither moves a
  // card the page has already counted.
  const initialLanding = async () => {
    singleDossierStarted = true;
    if (singleDossier?.enabled) {
      const serial = landingSerial, access = listAccessEpoch;
      const still = () => singleDossier.enabled && canReadOpenDossiers() && serial === landingSerial && access === listAccessEpoch;
      if (route.act) return;
      // A prefetched opening can predate an Archive or Trash on another device.
      const commit = opening?.commit ?? messageAnswer.commit_seq;
      const fresh = () => Number.isSafeInteger(commit) && commit >= Math.max(bootstrap.transport?.live?.seq ?? 0, latestContentCommit());
      if (atUnread || atLatest || atWaiting || addressedDossier) {
        if (!atLatest || result.summary.latest_message_id) singleDossier.arriving = still;
        // An explicit address takes precedence over the saved reading place.
        // Draw its folder now. The normal landing still owns focus, read
        // marks, and scrolling to the exact card after writing recovers.
        const message = atUnread ? views.oldestUnread?.id : atLatest ? result.summary.latest_message_id :
          anchored ?? firstActiveQuestionOf(topic, bootstrap.actor);
        const root = views.messages.get(message)?.stack_position?.root_id ??
          (addressedDossier ? anchoredSource?.dossier?.root_id : null);
        if (root && still() && fresh() && document.visibilityState === 'visible' &&
            !(atWaiting && topic.asks?.some(ask => ask.message_id === message && ask.checking)) &&
            singleDossier.openingRoot(messageAnswer, { explicit: root }))
          await openDossiers.openBeforeRail(() =>
            singleDossier.open(root, { restore: false, focus: false, still, serial }));
        if (singleDossier.arriving?.() && !singleDossier.root) openDossiers.holdForAddress(root);
        return;
      }
      // An unscrolled Single Dossier visit remembers only the root.
      const saved = place?.single === true && typeof place.root === 'string' ? place : null;
      if (saved) singleDossier.returning = { place: saved };
      const explicit = anchored ? anchoredSource?.dossier?.root_id ?? await dossierRootForMessage(anchored) : null;
      if (still()) await startSingleDossier({ serial, saved: saved ?? (hasSavedPlace ? place : null), explicit,
        openingPage: fresh() ? messageAnswer : null });
      return;
    }
    if (views.directMessages && !anchored && !pageAnchor && !atUnread) views.directMessages.show();
    if (!dossierPaging || anchored || pageAnchor || route.act || atUnread || atLatest || notebookReturning()) return;
    const gesture = readingGesture, landing = landingSerial;
    const current = () => !retired && !topicUnavailable && gesture === readingGesture && landing === landingSerial;
    const beforeRead = openingBackground?.waiting;
    if (place?.atTop && !place.single) return;
    if (hasSavedPlace && !place.single && await landAtDossierHeader(place.root, place.offset, null, { current, keepSaved: true, beforeRead })) return;
    if (hasSavedPlace && !current()) return;
    if (messageAnswer.oldest_unread)
      await landAtDossierHeader(messageAnswer.unread_dossier_id, null, messageAnswer.oldest_unread.id,
        beforeRead ? { current, beforeRead } : undefined);
  };
  const firstReading = Promise.allSettled([run(loadMarks), run(initialLanding)]).then(() => { laidOut = true; noteRead(); });
  let openingNotebook = memoryAnswer ? Promise.resolve(memoryAnswer) : null;
  if (opening) {
    const cancel = new AbortController(), access = listAccessEpoch;
    const current = () => !cancel.signal.aborted && !retired && !registry.disposed && !topicUnavailable &&
      !authorityReviewPending() && listAccessEpoch === access;
    window.addEventListener('pagehide', () => cancel.abort(), { once: true });
    const optional = { view: (name, args) => api.view(name, args, {
      signal: cancel.signal, readClass: 'background', whileBusy: current,
    }) };
    openingNotebook = optional.view('memory_items', { owner_scope: views.scope, limit: 20 })
      .then(answer => checkedView(answer, bootstrap.instance_id)).catch(() => null);
    // The composer is already usable. Start its roster without waiting on
    // notebook or workspace data, using the same page-scoped cancellation.
    const openingMembers = run(() => refreshMembers(optional));
    run(async () => {
      const memory = await openingNotebook;
      if (!current()) return;
      if (memory) {
        inline.callbacks.notebook.mayWrite = memory.reader_may_write === true;
        if (!views.memoryTail) keepListAnchor(() => views.memoryPage(memory, { initial: true }));
        inline.paintStatus();
      }
      if (!newTopicArrival || !workspace) {
        const latestWorkspace = partner ? null : await optional.view('workspace', { workspace_id: topic.workspace_id })
          .then(answer => validate(answer).workspace).catch(() => null);
        if (!current()) return;
        keepListAnchor(() => paintWorkspace(latestWorkspace));
      }
      await openingMembers;
      if (!current()) return;
      await (colorsRead ?? colors.load().catch(() => {}));
      if (current()) await wakeLights.load();
    });
  }
  // The rails beside the page read through this run from now on (rails.mjs).
  const sharedLinks = topicSharedLinks = new TopicSharedLinks({
    topicId: topic.id, limit: Math.min(pageMax(), 100),
    current: () => !retired && shell.page === thisRun && !registry.disposed && !topicUnavailable &&
      !authorityReviewPending() && !freshness?.stopped && !api.signedOut,
    read: async (args, current) => {
      const answer = await displayView(api, 'topic_links', args, { readClass: 'background', whileBusy: current });
      return checkedView(answer, bootstrap.instance_id);
    },
    changed: options => {
      if (!retired) keepListAnchor(() => paintSharedCoverLinks(document, options), null, { coverChange: true });
      panes.things?.sharedLinksChanged(sharedLinks);
    },
  });
  sharedLinks.topicVersion = topic.version;
  const firstCardShown = messageAnswer.items?.length ? openTiming?.firstCard : null;
  (firstCardShown ?? new Promise(resolve => requestAnimationFrame(resolve))).then(() => {
    sharedLinks.start();
    if (dossierPaging) {
      dossierPaging.waitRootsReady = true;
      refreshPendingWaitRoots(dossierPaging);
    }
  });
  readyRails(topic.workspace_id, { initialRoute: route,
    compose: composeFromTopic, topic, topicRail, openDossiers, openingNotebook, outlineActorCheckpoint: actorCheckpoint, sharedLinks,
    prioritizeTopicList: () => atUnread && registry.inline?.editors.reply.openingRecovery === 'checking',
    deferOutlineStars: true,
    // A second move may already be owed while recovery still owns this run.
    starContinuationCurrent: () => !retired && !topicUnavailable && !shell.owed && !shell.leaving && !shell.restoringHistory && !shell.peopleFenced,
    topicReadAllowed: () => !authorityReviewPending() && !registry.disposed, readable: () => !topicUnavailable && !freshness?.stopped, currentTopic: () => topicWithWaitCounts(topic), askRevision, askDossier,
    fileChangesCovered: () => shell.fileChangesCovered(actorCheckpoint),
    fileChangesTracked: () => Boolean(actorCheckpoint && shell.fileCheckpoint), awaitFileChanges: () => freshness?.request(),
    addFilesAllowed: () => !retired && !authorityReviewPending() && registry?.inline?.destinationAvailable &&
      !registry.inline.editors.reply.unavailable,
    readingNavigation: () => releaseTopArrivals(),
    // The rail's Starred takes a star off (stack-feed.mjs); its Notebook section starts the topic's pages and the outcome's.
    unstar: star => stackFeed?.unstar(star), undoFeed: () => stackFeed?.undo(),
    keepBeforeDossierMove: () => keepWritingBeforeDossierMove(registry),
    dossierInFeed: root => stackFeed?.dossierInFeed(root) ?? false,
    undoRailDossier: report => stackFeed?.undoRailDossier(report),
    undoNotebookBatch: () => stackFeed?.undoBatch('memory.batch'),
    undoFileBatch: () => stackFeed?.undoBatch('file.archive'),
    undoLinkBatch: () => stackFeed?.undoBatch('workspace.link_batch_remove'),
    rememberDossierUndo: (undo, options) => stackFeed?.remember(undo, options) }, { deferNavigation: true });
  const stillArriving = () => !retired && !topicUnavailable && landingSerial === arrivalNavigation;
  const showArrivingNote = () => {
    if (!stillArriving()) return null;
    if (route.kind === 'topic') void run(showTopicKnowledge);
    return run(async () => (initialNote
      ? openNotebook(pageAnchor.id, { opener: $('main'),
        initialSource: { source: initialNote, currentCommit: latestContentCommit, confirmedThrough: noteThrough,
          currentAt: seq => live?.contentCurrentAt(seq) === true } })
      : openNotebook(pageAnchor.id, { opener: $('main') })));
  };
  const showNoteFirst = pageAnchor && !pageAnchor.revision && !opening?.editor;
  // A bounded opening can omit editor state. Keep its standalone read and
  // reply-copy discovery off the path to the note.
  if (showNoteFirst) {
    $('inline-composer').inert = true;
    await showArrivingNote();
  }
  if (retired) return;
  let resolveInitialWriting, linkedWritingStarted = false;
  const initialWriting = openingMessageLink
    ? new Promise(resolve => { resolveInitialWriting = resolve; })
    : recoverTopicWriting(opening?.editor, journalRead);
  const linkedWriting = openingMessageLink ? () => {
    if (!linkedWritingStarted) {
      linkedWritingStarted = true;
      resolveInitialWriting(run(() => recoverTopicWriting(opening?.editor, journalRead)));
    }
    return initialWriting.then(() => !holdCardReplyRestores);
  } : null;
  if (!linkedWriting) await initialWriting;
  if (retired) return;
  document.body.dataset.ready = 'true';
  if (!views.directMessages && bootstrap.actor_kind === 'human' && (topic.kind === 'topic' || topic.kind === 'conversation')) {
    const readerTopic = topic.id, pinEpoch = listAccessEpoch;
    const current = () => !retired && !topicUnavailable && !shell.peopleFenced && !authorityReviewPending() &&
      !registry.disposed && topic?.id === readerTopic && listAccessEpoch === pinEpoch;
    topicPins = new TopicPins({ host: $('topic-pins'), topicId: readerTopic, workspaceId: topic.workspace_id, bootstrap, current, run,
      canUpdate: kind => !outcomeReached && (kind !== 'cover' || !topic?.archived),
      markDone: (item, anchor, title) => current() && stackFeed?.markPanelDone(item, anchor, title),
      read: (name, args, options) => api.view(name, args, options),
      send: (target, args) => {
        const { authority_id, authority_epoch } = registry.runtime.current;
        return api.command({ v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(),
          kind: 'topic_pin.set', target, expected: { authority: { authority_id, authority_epoch } }, args });
      },
      openPicture: openImageWindow,
      openFile: (pin, opener, still) => fileOpenActions(opener, { attachment: pin.attachment, source: pin.source_ref,
        topicId: readerTopic, api, instanceId: bootstrap.instance_id, current: still, notice: status }).open(),
      openPage: (id, opener) => openNotebook(id, { opener }),
      openMenu: openMessageMenu, copyLink: copyLinkOnPage,
      openWindow: async (pin, opener, still) => {
        const windows = messageWindows;
        if (!windows?.desktop.matches || document.documentElement.hasAttribute('data-touch-card-tools')) {
          return openSource({ kind: 'message', id: pin.id }, opener, null, 'reply', null, { still });
        }
        if (pin.kind !== 'message') return openDockDossierWindow(pin.root_id, null, opener, still);
        const valid = () => still() && windows === messageWindows && windows.current();
        if (!valid() || (!windows.isPoppedOut(pin.id) && !windows.canOpen())) return;
        if (cardReplies.shown(pin.id) && !await cardReplies.close(pin.id, { focus: false })) return;
        if (!feedMessages().has(pin.id)) {
          const loaded = await loadDossierMembers(pin.root_id, null, pin.id, valid, { background: false, pin: pin.id });
          if (!valid()) return;
          if (!loaded) throw Error('This pinned message is unavailable or has moved.');
        }
        if (valid() && !windows.open(pin.id, { focus: true, save: true })) {
          throw Error('This pinned message cannot be opened in a window.');
        }
      },
      openWikiPage: (route, opener) => openDestination(route, 'the wiki page', opener),
      thumbnail: pin => pin.kind === 'wiki_page'
        ? pageImage(pin.photo.attachment, pin.photo.source_ref) : cardImageBytes(pin.id)(pin.attachment),
      nameOf: displayActor, paintCard: paintPinnedCard, onScreen, active: readingAllowed,
      see: (item, revision) => readThrough.seenMessage(item.topic_id, { id: item.id, seq: item.seq, revision }),
      openTopic: (destination, message, opener) => openDestination({ ...topicTarget(destination.id, message), land: 'dossier' },
        destination.title, opener),
      openMessage: (id, opener, current) => landOnMessage(id, { exact: true, highlight: true, current }),
      openPreview: (id, opener, still) => openSource({ kind: 'message', id }, opener, null, 'reply', null, { still }),
      focusFeed: () => { const feed = $('messages'); feed.tabIndex = -1; feed.focus({ preventScroll: true }); },
      hold: paint => holdFeedPanel($('topic-pins'), paint),
      center: (root, still) => singleDossier?.enabled ? openSingleDossier(root, { restore: false, focus: false, still, fromPins: true }) : false,
    });
    const pins = topicPins, view = singleDossier;
    stackFeed.pinItems = item => pins.menuItems(item);
    pins.pinsChanged = () => { if (current() && menu?.lit) menu.paintBar(); };
    readThrough.pinsShown = () => pins.readShown();
    readThrough.pinsChanged = () => pins.schedule();
    void initialWriting.then(() => {
      if (current()) afterPaint(window, () => () => {
        if (!current()) return;
        void pins.start();
        if (view === singleDossier && view?.wheelhouse) {
          view.feedHost = $('feed-wheelhouse');
          if (!view.enabled && !stackFeed.noticePage) view.wheelhouse.showFeed(view.feedHost);
        }
      });
    });
  }
  const forYouMedia = watchForYouViewport();
  if (messageWindows) menu.paint();
  if (messageWindows || forYouMedia?.matches) {
    const restore = () => run(async () => {
      void run(openForYouWindow);
      if (!messageWindows) return;
      if (linkedWriting) { await initialWriting; if (holdCardReplyRestores) return; }
      if (retired) return;
      menu?.paintBar();
      return messageWindows.restore();
    });
    if (window.requestIdleCallback) window.requestIdleCallback(restore, { timeout: 1500 });
    else setTimeout(restore, 0);
  }
  // Keep optional stars behind the first version check, without holding
  // readiness or the unread destination on that check.
  const starsStarted = run(async () => {
    await initialWriting;
    await inlineDiscovery;
    if (retired) return false;
    panes.outline?.startStars(shell.handles);
    return true;
  });
  const recordOpening = () => {
    if (!openTiming) return;
    const openApi = api;
    const build = actionTimings?.build ?? 'unversioned';
    openTiming.finish({ topicId, messageCount: result.summary.message_count, build,
      current: () => !shell.peopleFenced && !openApi.signedOut,
      starsStarted, starsCurrent: () => !retired && !shell.owed && !shell.leaving && !shell.peopleFenced,
      send: row => actionReporter({ instanceId: bootstrap.instance_id, send: envelope => openApi.command(envelope),
        authority: () => registry.runtime.current })([row], row.id) });
  };
  if (!openingMessageLink) recordOpening();
  enableFreshness(checkpoint, actorCheckpoint, preparedOpening ? null : bootstrap.transport?.live?.seq);
  if (!newTopicArrival) shell.finishReady?.(thisRun);
  if (isKnowledgeRoute(route) && stillArriving()) run(() => openWikiAddress(route, stillArriving, wikiAccess));
  const pickTopicAgents = !partner && !isKnowledgeRoute(route) && !anchored && !pageAnchor && !atUnread && !atLatest && emptyTopicForFirstMessage() &&
    managesTopic(topic, bootstrap.actor) && !views.participants.some(topicWorker);
  const initialAgents = !partner && (!newTopicArrival || !shell.owed) && restoreTopicAgents(
    teamLanding ?? teamAgentArrival ?? (route.view === 'agents' || pickTopicAgents ? {} : null), stillArriving);
  if (newTopicArrival) {
    await shell.waitForTopicCreationView?.(initialAgents);
    if (retired) return;
    shell.finishReady?.(thisRun);
  }
  // A message's link opens its topic, or its outcome's conversation, with that
  // message in the Reader; the address then names the page alone, as any does.
  // This run's first marks read establishes what its reading act may clear.
  // The older pages begin only after that baseline, as on a card already shown.
  const finishDossierArrival = () => {
    if (!singleDossier?.arriving) return;
    openDossiers.finishAddress();
    singleDossier.arriving = null;
    singleDossier.notify();
  };
  finishWritingArrival = () => {
    finishWritingArrival = null;
    // Recovery can finish after the outline has already landed another choice.
    const still = () => !retired && !topicUnavailable && landingSerial === arrivalNavigation;
    if (!still()) {
      finishDossierArrival();
      if (!retired) void linkedWriting?.();
      if (openingPeopleLink && !retired && !topicUnavailable) shell.rename(route, location.hash);
      finishLinkedOpening();
      return;
    }
    writeTopicOnArrival({ route, topic, registry, shell, field: pickTopicAgents ? null : inline.field, current: still });
    const landOnUnread = async () => {
      try {
        if (!still()) return;
        // Pressing the unread count in the phone drawer closes it like any move.
        if (shell.drawer?.isOpen()) shell.drawer.close();
        if (!views.oldestUnread && singleDossier?.enabled)
          return await startSingleDossier({ serial: arrivalNavigation, current: still });
        return await landUnreadMessage(views.oldestUnread, { still });
      } finally {
        finishDossierArrival();
      }
    };
    if (atUnread) run(() => firstReading.then(landOnUnread));
    if (atLatest && result.summary.latest_message_id) {
      const gesture = readingGesture;
      const current = () => still() && gesture === readingGesture;
      run(() => firstReading.then(() => {
        if (!current()) return;
        const id = result.summary.latest_message_id;
        // Keep the transcript's initial bottom landing if the newest ask has no bubble.
        if (views.directMessages && ownWithdrawnQuestion(views.messages.get(id), bootstrap.actor)) return;
        return landOnMessage(id, { serial: arrivalNavigation, current });
      }).finally(finishDossierArrival));
    }
    if (anchored && anchoredLand) {
      run(async () => {
        const arrival = menuArrival && consumeMenuRoute(menuArrival);
        if (atWaiting || addressedDossier) {
          const current = () => still() && (!addressedDossier || addressGesture === readingGesture);
          try {
            await firstReading;
            if (!current()) return;
            const question = anchoredLand === 'question';
            const landed = atWaiting ? await landOnTopicWait(anchored, arrivalNavigation, { preview: anchoredLand === 'preview' }) :
              await landOnMessage(anchored, { serial: arrivalNavigation, current, dossier: anchoredDossier,
                question, exact: question, source: anchoredSource });
            if (!landed) return;
          } finally { finishDossierArrival(); }
        } else if (!await landOnMessage(anchored, { source: anchoredSource })) return;
        if (retired || topicUnavailable) return;
        if (arrival) openDossierMenuRoute(anchored, menuArrival);
        else if (notebookReturning()) notebookSheetOf().resume();
      });
    } else if (anchored) {
      const entry = messageEntries.get(anchored), card = entry && cardIn(entry);
      run(async () => {
        try {
          if (messageWindows?.canLand(anchored, anchoredSource?.dossier?.root_id)) {
            const gesture = readingGesture;
            const current = () => still() && gesture === readingGesture;
            await linkedWriting?.();
            if (!current()) return;
            if (await landOnMessage(anchored, { serial: arrivalNavigation, current,
              source: anchoredSource, windowOnly: true, highlight: true })) {
              if (openingPeopleLink) shell.rename(route, location.hash);
              if (notebookReturning()) notebookSheetOf().resume();
              return;
            }
            if (!current()) return;
          }
          const shown = await openSource({ kind: 'message', id: anchored }, card || $('main'), null, 'reply', null, { land: true,
            linkedWriting, sourceShown: openingMessageLink ? () => {
              void linkedWriting?.();
              if (!arrivingMessage) return;
              if (openingPeopleLink && !retired) shell.rename(route, location.hash);
              openTiming?.cardsShown();
              finishLinkedOpening();
            } : null });
          if (shown && openingPeopleLink && !retired) shell.rename(route, location.hash);
          if (!retired && notebookReturning()) notebookSheetOf().resume();
        } finally { void linkedWriting?.(); finishLinkedOpening(); }
      });
    } else if (atWaiting) {
      run(() => firstReading.then(() => still() && landOnTopicWait(null, arrivalNavigation)).finally(finishDossierArrival));
    } else if (!pageAnchor && notebookReturning()) {
      // Back from a reply stack in another topic, by the way back its Reader showed.
      notebookSheetOf().resume();
    }
    if (pageAnchor?.revision) run(async () => openSource(await pageSource(pageAnchor), $('main')));
  };
  if (pageAnchor && !pageAnchor.revision && !showNoteFirst) showArrivingNote();
  if (openingMessageLink || !holdCardReplyRestores) finishWritingArrival();
  if (menuArrival?.act === 'agent-ask' && topic.kind === 'conversation' && consumeMenuRoute(menuArrival)) run(async () => {
    const actor = menuArrival.choice;
    if (actor === bootstrap.actor) return;
    if (outcomeMembers === null) await refreshMembers();
    if (retired || topicUnavailable || topic?.id !== topicId) return;
    const member = outcomeMembers?.find(person => person.actor_id === actor);
    if (member?.kind === 'agent' && member.enabled !== false && !actorSeatEnded(actor))
      inline?.popAgentCardAsk(actor, $('new-message'));
  });
  if (['topic-rename', 'topic-settings'].includes(route.act) && consumeMenuRoute(route)) run(() => runTopicMenuAction(topic, route.act.slice(6)));
  if (route.act === 'discussion-answer' && consumeMenuRoute(route)) run(async () => {
    const split = route.choice.indexOf(':');
    await openWikiDiscussion({ kind: route.choice.slice(0, split), ref: route.choice.slice(split + 1),
      topicId: route.id, messageId: route.message }, $('main'));
  });
  if (route.act === 'wiki-completion' && consumeMenuRoute(route)) run(async () => {
    const ids = completionTarget(route.choice), landing = landingSerial, gesture = readingGesture;
    const current = () => topic?.id === route.id && landingSerial === landing && readingGesture === gesture &&
      !retired && !topicUnavailable && !shell.peopleFenced && !authorityReviewPending();
    if (ids && current()) await (await wikiCompletionFollowUp(route.id, ids, current))?.();
  });
  if (route.act === 'wiki-tonight' && consumeMenuRoute(route)) run(async () => {
    const { wiki } = await knowledgeControls(() => topic?.id === route.id && !retired)
      .read('knowledge_wiki', { wiki_id: route.choice });
    if (wiki.id === route.choice && wiki.topic_id === route.id && wiki.purpose === 'keeps') await openWikiProposals(wiki);
  });
  if (['wiki-page', 'wiki-deadline-fact', 'wiki-fact'].includes(route.act) && consumeMenuRoute(route)) run(() => openWikiAction(route));
  if (route.act === 'wiki-contested' && consumeMenuRoute(route)) {
    const [wiki, question] = contestedWikiTarget(route.choice);
    run(() => openContestedWiki(route.id, wiki, { question }));
  }
}
// One handoff to the shell-owned outline, things rail and phone drawers for
// both topic and outcome pages. The shell owns their lifetime and read queue.
function runTopicMenuAction(current, key, opener) {
  if (current.workspace_id === 'w-people' || retired || topicUnavailable || topicState?.topic?.id !== current.id) return false;
  if (key === 'state') {
    if (!topicState.says) throw Error('You can no longer change this topic.');
    return topicState.tap('state', () => current.state === 'done' ? 'active' : 'done', true);
  }
  if (key === 'archive') {
    if (!topicState.controls?.managed) throw Error('You can no longer archive this topic.');
    return topicState.tap('archived', () => !current.archived, true);
  }
  if (key === 'settings' || key === 'rename') {
    if (key === 'rename' && !topicState.controls?.managed) throw Error('You can no longer rename this topic.');
    settings.open(opener); if (key === 'rename') topicState.renaming(true); return true;
  }
  if (key === 'wiki-reading') {
    if (!topicState.controls?.managed) throw Error('You can no longer change how this topic is read.');
    return openWikiReadingMode(current, opener);
  }
  return false;
}

async function openWikiReadingMode(record, opener) {
  const active = () => !retired && !topicUnavailable && !shell.peopleFenced && !authorityReviewPending() &&
    topic?.id === record.id && !topic.archived;
  const { showWikiReadingMode } = await import('./wiki-reading-mode.mjs');
  if (!active()) return;
  const dialog = $('topic-settings');
  dialog.querySelector('[data-wiki-reading]')?.remove();
  settings.open(opener);
  const host = node('section', undefined, 'settings-section');
  host.dataset.wikiReading = '';
  $('settings-title').parentElement.after(host);
  await showWikiReadingMode(host, record.id, knowledgeControls(() => active() && dialog.open && host.isConnected),
    () => freshness?.request({ refresh: true }));
}
const railReadCurrent = () => !retired && (!registry || !registry.disposed);
function railListView(name, args, openingTrigger) {
  if (!registry) return displayView(api, name, args, { readClass: 'foreground', whileBusy: railReadCurrent });
  const current = () => railReadCurrent() && !authorityReviewPending();
  return displayRead(api, name, args, () => repeatBusyRead(() =>
    registry.cleanup.list(options => api.view(name, args, { ...options, openingTrigger })), current), { whileBusy: current });
}

function composeFromTopic(target, opener) {
  if (retired || shell.between || api.signedOut) return;
  if (outcomePencil) outcomePencil.openDestination(target, opener);
  else inline?.popDestination(target, opener);
}

function readyRails(workspaceId, handles = {}, options = {}) {
  shell.ready({ api, bootstrap, live, personPage, beginTiming, railReadOrder, newPersonMarker, workspaceId, workspaceTitle: $('workspace-name').textContent, topic: null, pageMax: pageMax(),
    followingChanged: () => { attention?.refresh(); forYouWindow?.refresh(0); },
    forYouOutcomes: items => forYouWindow?.setOutcomes(items),
    forYouDismissals, openRailForYou: bootstrap.actor_kind === 'human' ? opener => run(() => openRailForYou(opener)) : null,
    ...(bootstrap.actor_kind === 'human' && handles.topic?.id
      ? { pickedTag: () => railTag, clearTag: () => chooseRailTag(null) } : {}),
    displayPerson: displayActor, navigationCurrent: () => { const serial = landingSerial; return () => !retired && landingSerial === serial; },
    view: async (name, args, readClass = 'background', whileBusy, openingTrigger, signal, readTurn) =>
      checkedView(await api.view(name, args, { readClass, whileBusy, openingTrigger, signal, readTurn }), bootstrap.instance_id),
    open: (target, title, from) => openDestination(target, title, from), notebookCreate: notebookCreator, tagRailResource, tagRailDossier,
    dossierMenu: railDossierMenu, dossierMenuChoice: runDossierMenuChoice, topicMenuAction: runTopicMenuAction,
    closeTopic: (current, envelope) => topicClosing.send(current, envelope),
    topicTitleSaved: result => {
      if (!retired && !topicUnavailable && topic?.id === result.topic_id && result.version >= topic.version) topicState?.advance(result);
    },
    undoTopicClose: id => topicClosing.undo(id),
    floatStarredPage, floatStarredDossier, captureImageStar, picturePinItems,
    linkPinItems: (seq, save) => topicPins && topicPins.topicId === handles.topic?.id
      ? topicPins.linkItems(seq, workspaceId, save) : [],
    floatStarredImage: (ref, opener) => {
      const windows = imageWindowsForPage();
      if (!windows.desktop.matches) return panes.outline?.menus.notice('Widen this page to open picture windows.', opener);
      windows.open(ref, opener, null, { bottomRight: true });
    },
    notebookMenu: (source, row, choose) => [
      ...(!source.deleted ? pagePinItems(source.source_ref.id, source.owner_scope) : []),
      ...notebookRailMenu().items(source, choose, row.ownerDocument, row),
    ],
    notebookMenuAction: (source, key, label, row, commands, notice) => notebookRailMenu().act(source, key, label, row, commands, shell.handles, notice),
    markMenu: markFromRail, captureArchiveReading: (root, through, topicId) => topic?.id === topicId ? captureArchiveReading(root, through) : null,
    menuChanged: () => { freshness?.invalidate('acts', 0, true); freshness?.request(); }, onMemoryStars: typeof observeOpenNotebookStars === 'function' ? observeOpenNotebookStars : null, ...handles }, options);
  topicClosing?.start();
}
// A notification opens its readable topic, or Outcomes when access is gone.
function openSent(item) {
  return item.topic_readable ? openDestination({ kind: 'topic', id: item.topic.id }, item.topic.title) : openDestination({ kind: 'root' }, 'Outcomes');
}
// The topic's participants and the names the composer offers. Readers may
// add participants. The topic creator and outcome organisers may remove them.
function paintParticipants(current, participants) {
  if (outsideInvite?.topicId === current.id && !mayInviteOutsideAgent(current)) closeOutsideInvite();
  outsideParticipants = new Map(participants.filter(person => person.outside === true).map(person => [actorId(person), person]));
  paintOutsideWarning($('outside-topic-warning'), outsideAudience(participants),
    (person, opener) => run(() => showOutsideAgentCard(person.actor_id, current.id, opener)));
  const card = outsideAgentCard;
  if (card?.person.topic_id === current.id && !card.busy) {
    const next = participants.find(person => person.actor_id === card.person.actor_id && person.outside === true);
    if (!next) closeOutsideAgentCard();
    else if (next.last_seen !== card.person.last_seen || next.revoked_at !== card.person.revoked_at ||
        next.outside_owner !== card.person.outside_owner || current.title !== card.title) card.paint(next, current.title);
  }
  const people = participants.map(person => !person.seat_ended && actorSeatEnded(person.actor_id) ? { ...person, seat_ended: true } : person);
  const otherHuman = people.some(person => person.kind === 'human' && person.enabled && person.actor_id !== bootstrap.actor);
  $('main').toggleAttribute('data-hide-unwatched', bootstrap.actor_kind !== 'human' || otherHuman);
  const mayAdd = canAddTopicParticipants(current);
  participantsPanel?.paint(people, mayAdd && managesTopic(current, bootstrap.actor), current.version, mayAdd);
  topicAgents?.page?.paint();
  // The team's entries come first: they carry names, which participants do not.
  // A disabled person cannot be sent to, so they are not offered.
  fillNames($('addressable-names'), [...outcomeMembers ?? [], ...participants].filter(person => person.enabled !== false &&
    (person.outside !== true || person.receiving !== false))
    .map(person => ({ ...person, id: person.actor_id })), personChoice);
  // Participant and team reads can supply names before the directory does.
  for (const entry of messageEntries.values()) paintFold(entry);
  // Who may be addressed changed: repaint the recipient chips and choice.
  dossierWakeRoster = wakeRosterRevision(current, participants);
  paintVisitorRecipients();
  coverAsks?.paintRecipients(current.id);
}
function wakeRosterRevision(current, participants) {
  return current.dossier_wake ? JSON.stringify([
    current.id, current.dossier_wake_coordinator, current.owner_id, current.creator_id, current.dossier_wake_team,
    participants.map(person => [person.actor_id, person.enabled, person.receiving]),
  ]) : null;
}
function topicVisitingAgents() {
  const waiting = views?.dossierPaging?.agentAttention?.waiting_by_author ?? {};
  return (outcomeMembers ?? []).filter(person => person.kind === 'agent' && !person.seat_ended && person.enabled !== false &&
    Object.hasOwn(waiting, person.actor_id) && waiting[person.actor_id].count > 0);
}
function paintVisitorRecipients() {
  if (reader?.sessions) {
    reader.paintRecipients(); reader.paintChoice?.();
    reader.input?.mentions?.refresh();
  }
  if (inline?.editor) {
    inline.paintRecipients(); inline.paintChoice?.();
    inline.input?.mentions?.refresh();
  }
  cardReplies?.paint();
  for (const { ui } of cardReplies?.rows.values() ?? []) ui.input?.mentions?.refresh();
  for (const ui of wikiReplyComposers) if (ui.editor) {
    ui.paintRecipients();
    ui.paintChoice();
    ui.input?.mentions?.refresh();
  }
}
// The topic's people a message can be to, as names tapped once: everyone in it but the reader.
function addressPeople() {
  return (participantsPanel?.presentPeople() ?? views?.participants ?? [])
    .filter(person => person.enabled !== false && person.actor_id !== bootstrap.actor &&
      (person.outside !== true || person.receiving !== false)).map(person => person.actor_id);
}
function designMentionPeople(topicId) {
  return [...outcomeMembers ?? [], ...topicId === topic?.id ? views?.participants ?? [] : []]
    .filter(person => person.enabled !== false)
    .map(person => ({ id: person.actor_id, name: person.name ?? directoryNames.get(person.actor_id) }));
}
function actorSeatEnded(id) {
  return [...views?.participants ?? [], ...outcomeMembers ?? [], ...directoryPeople]
    .some(person => (person.actor_id ?? person.id) === id && person.seat_ended);
}
function canAddTopicParticipants(current) {
  return current.workspace_id !== 'w-people' && current.kind !== 'conversation' && Boolean(bootstrap.actor);
}
// Whether a message to name would reach them: they must be able to see the
// topic. Unknown when the outcome's team could not be read.
function recipientReach(name, topicId = topic?.id) {
  if (!topic || topicId !== topic.id || !views?.participants) return null;
  const panel = participantsPanel, present = panel?.presentPeople() ?? views.participants;
  const add = canAddTopicParticipants(topic) ? () => {
    if (panel === participantsPanel && topicId === topic?.id && panel?.topicAdd.current()) return setParticipation(name, true);
  } : null;
  const known = [...present, ...outcomeMembers ?? []].find(person => person.actor_id === name);
  if (known?.enabled === false || known?.outside === true && known.receiving === false) return { reachable: false, disabled: true };
  if (present.some(person => person.actor_id === name)) return { reachable: true };
  if (known?.kind === 'agent' && outcomeMembers?.some(person => person.actor_id === name)) {
    return { reachable: true, visiting: true };
  }
  if ([topic.owner_id, topic.creator_id].includes(name)) return { reachable: true };
  if (outcomeMembers === null) return null;
  return { reachable: outcomeMembers.some(person => person.actor_id === name), add, scope: topic.id };
}
async function setParticipation(id, present, at = 0) {
  const revision = Math.max(topic.version, at);
  const receipt = await setPresence('participation.set', { topic_id: topic.id }, 'topic_revision', revision, { actor_id: id, present });
  freshness?.request();
  return receipt;
}
function setAgentTopicPresence(actor, entry, present) {
  return setPresence('participation.set', { topic_id: entry.topic_id }, 'topic_revision', entry.topic_revision,
    { actor_id: actor, present });
}
// participation.set and workspace.member_set check the topic's or outcome's
// revision, which any message there advances. Each states its result outright
// (present or not), so a conflict is answered by sending the same change once
// more at the revision the refusal reports; a second conflict is shown.
async function setPresence(kind, target, field, revision, args) {
  const { authority_id, authority_epoch } = bootstrap.authority;
  const send = at => api.command({ v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(), kind, target,
    expected: { [field]: at, authority: { authority_id, authority_epoch } }, args });
  let receipt = await send(revision);
  const current = receipt?.error?.code === 'REVISION_CONFLICT' ? receipt.error.current_versions?.[field] : undefined;
  if (Number.isInteger(current) && current !== revision) receipt = await send(current);
  if (receipt?.error?.code !== 'REVISION_CONFLICT') return receipt;
  return { ...receipt, error: { ...receipt.error, message: 'Someone else changed this at the same moment. Try again.' } };
}
// The team behind the composer's names. An admitted change needs a read
// started after it, and a failed read leaves that change owing a refresh.
let membersRead = null;
function refreshMembers(memberApi = api, current = null) {
  if (!topic || personPage) return null;
  if (current && membersRead) return membersRead.catch(() => {}).then(() => current() && refreshMembers(memberApi, current));
  let denied = false;
  membersRead ??= readMembers(memberApi, bootstrap.instance_id, topic.workspace_id)
    .catch(error => {
      if (error.details?.error?.code === 'FORBIDDEN') { denied = true; return null; }
      if (current) throw error;
      return outcomeMembers;
    })
    .then(members => {
      if (retired || current && !current()) return false;
      if (denied) {
        closeTopicKnowledge(true);
        desktopTopicBar?.setKnowledgeCount(null);
      }
      outcomeMembers = members;
      if (views?.participants) paintParticipants(topic, views.participants);
      // An outcome worker may not be a Conversation participant. A pending
      // pulse already reads the latest roster immediately before paint.
      const wheel = topic.kind === 'conversation' && singleDossier?.wheelhouse;
      if (wheel?.visit?.feed && !wheel.visit.pending) wheel.refresh();
      return true;
    })
    .finally(() => { membersRead = null; });
  return membersRead;
}
// Seat events can change both team and participant badges without changing the topic version.
async function refreshSeatPeople() {
  const current = views, id = topic.id, access = listAccessEpoch;
  const currentRun = () => !retired && !registry.disposed && views === current && topic.id === id &&
    access === listAccessEpoch && !authorityReviewPending();
  if (topicUnavailable) return true;
  if (!currentRun()) return false;
  let answer, teamRead;
  try {
    [answer, teamRead] = await Promise.all([
      api.view('topic', { topic_id: id }, { readClass: 'background' }).then(reply => checkedView(reply, bootstrap.instance_id)),
      refreshMembers(api, currentRun),
    ]);
  } catch (error) {
    if (!currentRun()) return false;
    if (topicUnavailable || readFailure(error).kind === 'forbidden') return true;
    throw error;
  }
  if (stackFeed?.singleDossierWorkflow?.flight) await stackFeed.singleDossierWorkflow.flight;
  if (topicUnavailable) return true;
  if (!currentRun() || teamRead === false || !Array.isArray(answer.participants) || !Array.isArray(current.participants)) return false;
  const ended = new Set(answer.participants.filter(person => person.seat_ended).map(person => person.actor_id));
  current.participants = current.participants.map(person => ended.has(person.actor_id) ? { ...person, seat_ended: true } : person);
  paintParticipants(topic, current.participants);
  for (const row of document.querySelectorAll('.mention-pick [data-actor-id]')) markMentionSeat(row, actorSeatEnded(row.dataset.actorId));
  return true;
}
// The directory feeds every field that adds someone to a team or topic; it is
// read at start and again whenever such a field is focused.
let directoryRead = null, directoryPeople = [], directoryNames = new Map();
async function refreshDirectory(fresh = false) {
  // A pre-existing lookup may have started before the change we are applying.
  while (fresh && directoryRead) await directoryRead.catch(() => {});
  directoryRead ??= readDirectory(api, bootstrap.instance_id, { readClass: fresh ? 'foreground' : 'background' }).then(({ items }) => {
    directoryPeople = items;
    outsideDirectory = new Map(items.filter(person => person.outside === true).map(person => [actorId(person), person]));
    directoryNames = new Map(items.map(person => [actorId(person), person.name]));
    fillNames($('directory-names'), items, personChoice);
    if (!bootstrap.person) deviceSettings.renameViewer(displayActor(bootstrap.actor));
    teamPanel?.paintPeople(); teamPanel?.paintChoices();
    const onTopic = topic && shell.handles?.topic?.id === topic.id;
    const hasParticipants = onTopic && views?.participants;
    if (hasParticipants) paintParticipants(topic, views.participants);
    // The background directory may arrive after a card. Update labels in
    // place, without reloading content or rearranging what is being read.
    if (views) {
      const messages = feedMessages();
      for (const entry of messageEntries.values()) {
        const card = cardIn(entry), item = card && messages.get(card.dataset.id);
        if (item) {
          paintCardAuthor(card.querySelector('.message-author'), item);
          if (!hasParticipants) paintFold(entry);
          if (item.reply_to) paintReplyContext(card, item);
          if (item.design) paintFeedDesign(card, item);
          if (item.about) paintAbout(card, item, bootstrap.actor, openLinked, document, displayActor);
          if (here?.conversation) paintConversationItem(card, item, openLinked, document, displayActor);
          if (item.reactions) menu?.paintMessage(item.id, entry);
        }
      }
    }
    if (onTopic && views) {
      if (topicState) topicState.paint(topic, views.participants);
      else paintHeader(topic);
    }
    if ($('messages').querySelector('[data-pending-send]')) paintSubmittedWriting();
    if (shell.outline) shell.outline.paintActorNames();
    else topicRail?.paintActorNames();
    if (shell.handles?.outcomeTopics) shell.handles.centerPane?.repaint();
    if (waitingHost && attention?.last) {
      paintWaiting(waitingHost, attention.last, (id, title) => openDestination({ kind: 'topic', id }, title), displayActor);
    }
    if (reader?.source && !registry?.current?.sourceUnavailable) {
      reader.paintOrigin(reader.source);
      if (reactions && reader.source.source_ref.kind === 'message') paintReaderThumb$();
    }
    if (reader?.sessions) { if (!hasParticipants) reader.paintRecipients(); reader.paintChoice(); }
    if (inline?.editor) { if (!hasParticipants) inline.paintRecipients(); inline.paintChoice(); }
  })
    .finally(() => { directoryRead = null; });
  return fresh ? directoryRead : directoryRead.catch(() => {});
}
// A visible page reloads its lists after each commit and when shown again; a
// hidden one waits, as its reads do. load() settles false, or fails, when a
// list could not be read, and only then does the stream's return read again:
// anything saved while the stream was down changes its first number, which
// arrives as a commit, so a feed that keeps reconnecting rereads nothing.
// Returns the page's one reload, which its first read goes through as well;
// the page calls this before its first read, so a commit while that read is
// out is read after it.
function followCommits(load, changes = null, before = Promise.resolve(), outline = false, initiallyFull = true) {
  let owed = false, full = initiallyFull, scoped = false, reading = false, trigger = 'initial';
  let reconnectAt = null;
  const returns = outline && changes.enabled && live && 'seq' in live
    ? new OutlineReturn(live, document.visibilityState === 'visible') : null;
  const pass = reloader(async () => {
    await before;
    // A clear can notify subscribers before its receipt returns. Keep
    // those ordinary refreshes in the same frame as the landing.
    if (stackFeed?.singleDossierWorkflow?.flight) await stackFeed.singleDossierWorkflow.flight;
    if (changes && !changes.current()) return;
    const seq = returns?.sequence();
    const outlineReturn = changes?.outlineReturn;
    if (outlineReturn) changes.outlineReturn = false;
    const readingOnly = !full && reading && !scoped && !owed && changes?.reading;
    const openingTrigger = trigger;
    trigger = 'initial';
    reading = scoped = false;
    owed = true;
    let batch = null;
    if (changes && !full) {
      try { batch = readingOnly ? { dirty: changes.reading(), accept() {} } : await changes.next(); }
      catch {
        // A failed change window is no evidence that the lists are current.
        // Use their existing full-read/error owners without accepting a cursor.
        // A resync clears its cursor in OutcomeChanges; the next pass baselines.
        full = true;
      }
    }
    const dirty = full || !batch ? null : batch.dirty;
    full = false;
    try {
      if (!dirty || dirty.size) owed = await load(dirty, outlineReturn && dirty !== null, openingTrigger, batch?.windows) === false;
      else owed = Boolean(outlineReturn) && await changes.notify(dirty, true) === false;
    }
    finally { if (!dirty && owed) full = true; }
    if (!owed) {
      batch?.accept();
      if (returns) returns.read = seq;
    }
  });
  const reload = (all = true, cause = 'recorded') => {
    full ||= all;
    scoped = true;
    // A commit queued during a return must not demote its foreground read.
    if (trigger !== 'visibility' && trigger !== 'reconnect') trigger = cause;
    return pass();
  };
  if (live) {
    live.listen(event => {
      returns?.observe(event);
      changes?.observe(event);
      // Live announces a return just before the matching commit, if any.
      if (event.state === 'live' && !event.initial) reconnectAt = event.seq;
      const content = refreshesContent(event), read = refreshesReading(event);
      if ((content || read) && (event.kind === 'commit' || owed) && document.visibilityState === 'visible') {
        if (read && !content && changes?.reading) {
          reading = true;
          if (!scoped) trigger = 'reading';
          run(pass);
        } else {
          // Merge a real commit into any already queued reading-only pass.
          const back = event.state === 'live' || Number.isSafeInteger(event.seq) && event.seq === reconnectAt;
          run(() => reload(false, back ? 'reconnect' : 'commit'));
        }
      }
    });
    document.addEventListener('visibilitychange', () => {
      const visible = document.visibilityState === 'visible';
      const refresh = returns ? returns.visibility(visible) : visible ? 'full' : null;
      if (refresh || visible && changes?.outlineReturn) run(() => reload(refresh === 'full', 'visibility'));
    });
  }
  return reload;
}
// Retain the server's reply destination and coordinator rules. No special
// page, extra message cache, filter or navigation row is painted.
async function loadConversation() {
  if (!here) return true;
  try {
    const answer = checkedView(await api.view('conversation', { workspace_id: here.workspaceId }, { readClass: 'background' }), bootstrap.instance_id);
    here.view = answer.conversation;
    if (reader?.sessions && (here.view?.coordinator?.actor_id ?? null) !== readerCoordinatorPainted) {
      reader.paintRecipients(); reader.paintChoice();
    }
    if (inline?.editor && here.conversation) answeredBy(inline, $('inline-composer').querySelector('.audience'), inline.editor.draft.addressees, true);
    paintMessageContext();
    return true;
  } catch { return false; }
}
const openLinked = (kind, id) => kind === 'topic' ? run(() => openDestination({ kind: 'topic', id }, 'Topic')) : goToMessage(id);
function paintMessageContext() {
  if (!views) return;
  const messages = feedMessages();
  for (const entry of messageEntries.values()) {
    const card = cardIn(entry), item = card && messages.get(card.dataset.id);
    if (!item) continue;
    paintAbout(card, item, bootstrap.actor, openLinked, document, displayActor);
    if (here?.conversation) paintConversationItem(card, item, openLinked, document, displayActor);
    const author = card.querySelector('.message-author');
    if (author && here?.conversation) {
      paintAsksYou(author, item, here.view?.waits, bootstrap.actor, document, refreshFoldCue);
      refreshFoldCue(author);
    }
  }
}
// "Answered by [fable] [warp] [aim-ux] [Someone else]": the team's names tapped
// once (outcome-conversation.mjs), and a narrow field that names anyone else
// on Return. Naming someone addresses the message to them; with nobody named
// the coordinator answers. Off, the row is the plain Address row again.
const answering = new Set();
function answeredBy(composer, audience, names, on) {
  // Off, a row that was never turned on is already the plain Address row.
  if (!on && !answering.delete(audience)) return;
  if (on) answering.add(audience);
  // The row's label is the who panel's To (index.html), which it renames.
  // The topic's people and the name field are the naming sheet's (index.html).
  const label = audience.closest('.who-row').querySelector(':scope > .who-label'), input = audience.querySelector('.name-filter');
  const chips = audience.querySelector('.chips');
  if (!label.dataset.words) label.dataset.words = label.textContent;
  label.textContent = on ? 'Answered by' : label.dataset.words;
  input.placeholder = on ? 'Someone else' : 'Add a name';
  audience.classList.toggle('answered-by', on);
  let choices = audience.querySelector('.answerer-chips');
  if (!choices) {
    choices = document.createElement('span'); choices.className = 'answerer-chips'; choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', 'Who answers'); chips.parentElement.insertBefore(choices, chips);
  }
  choices.hidden = !on;
  const team = (outcomeMembers ?? []).filter(person => person.enabled !== false).map(person => person.actor_id);
  // The names wait for the conversation's view, which says who the coordinator is.
  const shown = on && here?.view ? paintAnswerers(choices, { coordinator: here.view.coordinator?.actor_id, members: team, names, reader: bootstrap.actor,
    nameOf: actorLabel,
    toggle: (id, add) => add ? composer.addName(id) : composer.removeName(id) }) : [];
  if (!shown.length) choices.replaceChildren();
  // A team member named here shows as their pressed chip, not twice.
  for (const chip of chips.children) chip.hidden = shown.includes(chip.dataset.name);
}
// The Reader's To row: a message in an ordinary topic of this outcome may go to its conversation.
function offerConversation(host, source, topicId) {
  if (!here?.view || here.conversation || source.source_ref.kind !== 'message' || source.whisper || source.topic_id !== topic?.id) return false;
  conversationDestination(host, { topic, conversation: here.view.topic_id, outcome: here.title, chosen: topicId });
  return true;
}
// The outcome's conversation, when a reply's topic is it: the words for
// where the reply goes, and the line saying what going there means. The
// Reader says them wherever writing goes there from another topic.
function conversationPlace(topicId) {
  return here?.view && topicId === here.view.topic_id ? { name: CONVERSATION_PLACE, note: CONVERSATION_NOTE(displayActor(here.view.coordinator?.actor_id)) } : null;
}
function paintReaderAudience(topicId, names = null) {
  const on = Boolean(here?.view && !here.conversation && topicId === here.view.topic_id);
  if (reader?.sessions && (on || answering.size)) answeredBy(reader, $('reply-audience'), names ?? reader.names(), on);
  // Remember the coordinator used by this paint, including paints before a
  // conversation refresh settles, so that read does not paint it twice.
  if (reader?.sessions) readerCoordinatorPainted = here?.view?.coordinator?.actor_id ?? null;
}
// Switching the Reader between this topic and the conversation opens the same
// message with the other destination. The writing moves there only when that
// draft is empty; two drafts are never merged, and writing that stays is said
// in one line (switchWriting). Images cannot be chosen while the other place
// opens (an open stops them), and words typed meanwhile are read after it, so
// they move too.
async function switchDestination(value) {
  const p = registry.current, ref = p?.source?.source_ref;
  if (!ref || ref.kind !== 'message' || value === p.editors.reply.context.topicId) return;
  if (![topic.id, here?.view?.topic_id].includes(value)) { reader.notice('Choose this topic or the outcome\'s conversation.'); return; }
  const left = p.editors.reply, place = left.context.topicId === topic.id ? 'This topic' : 'the conversation';
  const next = await registry.open(ref, { topicId: value, opener: p.opener, replyCard: p.replyCard });
  if (!next) return;
  const keep = editor => { if (reader.editor === editor) reader.drawEditor(); return registry.edited(editor); };
  if (await switchWriting(left, next.editors.reply, keep)) reader.notice(`Your writing for ${place} is kept there.`);
}
// The Done and Archived lines under the topic list, where the person's choice
// to keep each open is remembered, and the area the lists keep still under.
function topicFolds() {
  let storage = null;
  try { storage = window.localStorage; } catch { /* each line starts closed */ }
  const fold = name => ({ details: $(`${name}-topics`), label: $(`${name}-topics-label`), host: $(`${name}-topic-list`), more: $(`more-${name}-topics`) });
  return { done: fold('done'), archived: fold('archived'), storage, area: $('topic-navigation') };
}
// Rows a reload may ask for at once, from the server's own limits.
const pageMax = () => Number.isSafeInteger(bootstrap.limits?.page_max) ? bootstrap.limits.page_max : undefined;
// A link in a message's words to one of this Theseus's places opens it here.
openLinksWith((target, title, link, writtenQuery) => openDestination(target, title, link, writtenQuery));
// A topic's name for a link in a message's words: the open topic's, a listed
// topic's, or else one read of the topic, kept for the page. A topic the
// reader may not see stays unnamed; a read that failed is tried again the
// next time a message names it.
const topicNames = new Map();
function knownTopicName(id) {
  if (topic?.id === id) return topicDisplayTitle(topic) || null;
  const listed = topicRail?.title(id);
  return listed && listed !== id ? listed : null;
}
function topicName(id) {
  const known = knownTopicName(id);
  if (known) return known;
  if (!api || !bootstrap) return null;
  if (!topicNames.has(id)) {
    topicNames.set(id, api.view('topic', { topic_id: id }, { readClass: 'background' }).then(answer => {
      const found = checkedView(answer, bootstrap.instance_id).topic;
      return found?.id === id ? topicDisplayTitle(found) || null : null;
    }).catch(error => { if (readFailure(error).kind !== 'forbidden') topicNames.delete(id); return null; }));
  }
  return topicNames.get(id);
}
nameTopicsWith(topicName);
function navigateDestination(target, still, title, started, opening, depart) {
  // The editor saves have settled. Check other writing before the drawer
  // closes or the caller records a move. The shell checks again after I/O.
  if (movesInPlace(shell.route(), target)) shell.checkWriting();
  if (opening?.confirm) {
    if (shell.go(target, still, title, started, { ...opening, depart })) return true;
    return opening.confirm(null, still).then(confirmed => {
      if (!confirmed || !still()) return false;
      depart?.();
      shell.leave(routeHref(target));
      return true;
    });
  }
  depart?.();
  if (!shell.go(target, still, title, started, opening)) shell.leave(routeHref(target));
  return true;
}
// from: the link pressed, which takes the focus back when the Reader closes.
async function openDestination(target, title, from = null, writtenQuery = false, { notebookQuote = false, popped = false, railMove = null } = {}) {
  const landing = ++landingSerial;
  const wikiRoute = isKnowledgeRoute(target);
  if (target.kind === 'topic' && target.id === topic?.id && views) {
    if (topic.workspace_id === 'w-people') {
      if (target.view === 'agents') return false;
      if (target.message) personPage?.show('messages');
    }
    if (target.view === 'agents') {
      if (reader?.dialog.open) {
        topicNavigation?.cancelPending();
        await reader.close();
        if (reader.dialog.open || retired || topicUnavailable || landing !== landingSerial) return false;
      }
      return openAgentsTab($('topic-team-link'), !popped);
    }
    if (wikiRoute) {
      topicNavigation?.cancelPending();
      const fromTab = from === desktopTopicBar?.knowledgeTab;
      return run(() => openWikiAddress(target, () => landing === landingSerial && !retired && !topicUnavailable, null, !popped, fromTab));
    }
    if (Object.keys(target).length === 2 && (topicNavigation?.current?.view === 'agents' || topicKnowledgeHost || isKnowledgeRoute(topicNavigation?.current) ||
        (!popped && isKnowledgeRoute(shell.route())))) {
      return openFeedTab(!popped);
    }
  }
  let noteOpening = null;
  // Here the shared sheet reads the page by id through Core itself. Resolving
  // its label first must not replace this local opening or lose its opener.
  // Authored URL queries still confirm existence/access before opening. An
  // active Notebook quote already names its exact source and reply topic.
  const localPage = !writtenQuery && target.page && !target.revision && ((topic && views &&
    (target.kind === 'topic' ? target.id === topic.id : target.kind === 'workspace' && target.id === topic.workspace_id)) ||
    (!topic && pageHere && target.kind === 'workspace' && target.id === pageHereOutcome));
  if (!wikiRoute && !localPage && !notebookQuote && (writtenQuery || target.page) && (target.kind === 'topic' || target.page || target.kind === 'cards')) {
    const original = target;
    topicNavigation?.cancelPending();
    // A Reader preview still loading its editor keeps the ordinary lookup.
    const authored = writtenQuery && !reader?.pendingSource && movesInPlace(topicNavigation?.current, target) &&
      Object.keys(target).length === 2 && openingTopic(target) && target.id !== topic?.id;
    const timing = authored || target.kind === 'topic' && target.page && !target.revision ? new TopicOpeningTiming('switch') : null;
    const binding = bindingOf(bootstrap), token = api.token;
    const resolve = async (confirmOpening, wanted = () => true, signal) => {
      const current = () => !retired && landing === landingSerial && wanted();
      if (!current()) return null;
      try {
        const resolved = await resolveTopicLink(original, {
          read: (name, args) => {
            const done = timing?.read(name);
            return api.view(name, args, { readClass: 'foreground', signal }).finally(() => done?.());
          },
          instanceId: bootstrap.instance_id, workspaceId: topic?.workspace_id ?? shell.handles?.workspaceId ?? pageHereOutcome,
          ownerScope: linkOwnerScope?.(), current, confirm: true, currentTopicId: topic?.id, confirmOpening,
          openedPage: source => { if (timing) noteOpening = { source, timing, binding, token }; },
        });
        return current() ? resolved : null;
      } catch (error) {
        if (!current()) return null;
        const refused = ['TOPIC_NAME_UNKNOWN', 'TOPIC_NAME_AMBIGUOUS', 'LINK_DESTINATION_UNAVAILABLE', 'LINK_DESTINATION_UNCONFIRMED'].includes(error.code);
        if (!authored && !refused) return original;
        const notice = refused ? error : Error('The destination could not be confirmed. Retry the link.', { cause: error });
        if (notebookSheet?.showing && notebookSheet.current) notebookSheet.current.say(notice.message, 'attention');
        else if (linkNotice) linkNotice(notice.message);
        else stayedWhy(notice);
        return null;
      }
    };
    if (authored) noteOpening = { timing, confirm: resolve, holdSourceReads: () => holdOpeningReads(api) };
    else {
      target = await resolve();
      if (!target) return false;
    }
  }
  if (target.kind === 'topic' && target.id === topic?.id && views &&
      (target.at === 'waiting' || target.land === 'waiting' || target.land === 'preview')) {
    if (closeTopicKnowledge() === false) return false;
    return run(() => landOnTopicWait(target.message, landing, { preview: target.land === 'preview' }));
  }
  // A link to a message in the open topic opens it in the Reader, here.
  if (target.kind === 'topic' && target.message && topic && views && target.id === topic.id) {
    if (target.land) return run(async () => {
      if (closeTopicKnowledge() === false) return false;
      if (typeof closeTopicAgents === 'function' && !closeTopicAgents(false, { landing: true })) return false;
      if (target.land === 'question' && reader?.dialog.open) await reader.close('parent');
      if (!await landOnMessage(target.message, { serial: landing, dossier: target.land === 'dossier',
        question: target.land === 'question', exact: target.land === 'question', drawnStarredDossier: target.drawnStarredDossier })) return false;
      if (landing === landingSerial && target.act) return openDossierMenuRoute(target.message, target);
    });
    if (!reader?.dialog.open && messageWindows?.canLand(target.message)) {
      const gesture = readingGesture;
      const current = () => landing === landingSerial && gesture === readingGesture && !retired && !topicUnavailable;
      return run(async () => {
        if (await landOnMessage(target.message, { serial: landing, current, windowOnly: true, highlight: true })) {
          if (singleDossier?.enabled && current()) {
            const root = await dossierRootForMessage(target.message);
            if (root && root !== singleDossier.root && current())
              await openSingleDossier(root, { restore: false, focus: false, serial: landing, still: current });
          }
          return true;
        }
        if (!current()) return false;
        return openSource({ kind: 'message', id: target.message }, from?.isConnected ? from : document.activeElement,
          null, 'reply', null, { land: true });
      });
    }
    // From the Reader's own text, closing gives the focus to what opened the Reader.
    const opener = from?.closest?.('dialog') ? registry.current?.opener : from;
    return run(() => openSource({ kind: 'message', id: target.message }, opener?.isConnected ? opener : document.activeElement, null, 'reply', null, { land: true }));
  }
  // A link to a Notebook page this page can show opens it here: in the Reader
  // when it is the open topic's or its outcome's, in place on its outcome's page.
  if (target.page) {
    const page = { id: target.page, revision: target.revision ?? null };
    if (!notebookQuote && target.kind === 'topic' && target.id === topic?.id && views &&
        from?.closest('.message-card, #reader') && !topicKnowledgeHost) {
      return run(async () => {
        const current = () => !retired && landingSerial === landing && topic?.id === target.id;
        if (!await openWikiAddress(topicWikiTarget(target.id), current, null, !popped) || !current()) return false;
        const opener = desktopTopicBar?.knowledgeTab ?? $('main');
        if (!page.revision) return openNotebook(page.id, { opener });
        const source = await pageSource(page);
        return current() && openSource(source, opener);
      });
    }
    // As it stands, it opens in the composer over the page (notebook-sheet.mjs); at a revision, to read.
    if (!page.revision) {
      const opener = from?.closest?.('dialog') ? registry?.current?.opener : from;
      if (from?.closest?.('.dossier-cover') || (topic && views && (target.kind === 'topic' ? target.id === topic.id : target.id === topic.workspace_id)) || (!topic && pageHere && target.kind === 'workspace' && target.id === pageHereOutcome))
        return run(() => openNotebook(page.id, { opener: opener?.isConnected ? opener : document.activeElement }));
    }
    if (topic && views && (target.kind === 'topic' ? target.id === topic.id : target.id === topic.workspace_id)) {
      const opener = from?.closest?.('dialog') ? registry.current?.opener : from;
      return run(async () => openSource(await pageSource(page), opener?.isConnected ? opener : document.activeElement));
    }
    if (!topic && pageHere && target.kind === 'workspace' && target.id === pageHereOutcome) {
      return run(async () => pageHere.open(await pageSource(page), from?.isConnected ? from : document.activeElement));
    }
  }
  if (target.kind === 'topic' && target.id === topic?.id && ['wiki-page', 'wiki-deadline-fact', 'wiki-fact'].includes(target.act)) {
    return run(() => openWikiAction(target, !popped));
  }
  // A page whose start failed has no navigation; leave it for the destination.
  if (!topicNavigation) { shell.leave(routeHref(target)); return; }
  const notice=$('topic-navigation-status');showLine(notice,'');
  // Rail recovery belongs to this attempt, never to the cloned route. A
  // monogram may open a Conversation or the legacy outcome home.
  const opening = railMove ? { railMove } : target.kind === 'topic' ? noteOpening : null;
  const pending = topicNavigation.openTarget(target, title, opening);
  const serial = topicNavigation.serial;
  // A press on a rail row whose move went nowhere (the place being read, or a
  // move the guard refused) lands as a move does (in-place-navigation.mjs).
  const stayed = () => {
    shell.stayed();
    // Re-selecting the same row superseded the pending landing, but
    // no new page will arrive to resume its saved center.
    if (landing === landingSerial && singleDossier?.returning && !topicAgents && !topicKnowledgeHost)
      resumeDossierReturn();
  };
  try { const moved = await pending; if (!moved) stayed(); return moved; }
  catch(error) {
    if(serial!==topicNavigation.serial)return;
    stayed();
    stayedWhy(error);
  }
}
// Why the page stayed, said by the topic line: for a move the guard refused,
// and for one the shell refused once it had read the build (in-place-navigation.mjs, decide).
function stayedWhy(error, said = () => error) {
  if (retired) return;
  const notice = $('topic-navigation-status');
  showLine(notice, said());
  if (pageToasts) return;
  // The open Reader or New message sheet covers the topic line.
  const near = $('reader').open ? 'reader-notice' : $('new-message-sheet').open ? 'inline-notice' : null;
  if (near) showLine($(near), said()); else notice.scrollIntoView({ block: 'nearest' });
}
function updatedNotice(reload) {
  if (releaseToasts) return releaseToasts.offerReload(reload);
  stayedWhy(null, () => {
    const again = node('button', 'Reload'); again.type = 'button'; again.className = 'updated-reload';
    again.setAttribute('aria-label', 'Reload Theseus');
    again.onclick = reload; return ['Theseus updated.', again];
  });
}
function recoverToast() {
  const build = shell.confirmedBuild;
  const newer = shell.build && build !== shell.build && build !== offeredBuild;
  const reconnecting = Boolean(releaseToasts.gap);
  if (!reconnecting && !newer || shell.reloadHiddenBuild()) return;
  if (newer) {
    offeredBuild = build;
    void shell.prefetchBuild(build);
    updatedNotice(() => shell.leave());
  }
  // What failed while Theseus was away doesn't count toward a visible delay.
  if (freshness) freshness.failures = 0;
  if (reconnecting) freshness?.restartLag();
  releaseToasts.recovered();
  healthLight?.paint();
}
// painted hears the outcome rows after each read (the outcome page's "Also waiting on you" line).
// Home rows offer the owner's Bring back action.
function initializeOutcomeNavigation(current=null,painted=()=>{},homeRows=false) {
  const home=event=>{
    if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    event.preventDefault();return openDestination({kind:'root'},'Outcomes');
  };
  $('outcomes-home').onclick=home;document.querySelector('.wordmark').onclick=home;
  // New outcome is one title line under the heading: Return creates it and opens its page.
  $('new-outcome').disabled=false;
  const outcomes=new OutcomeStart({api,bootstrap});
  const line=new OneLine({id:'new-outcome-title',label:'Title of the new outcome',placeholder:'New outcome title',className:'rail-line',
    submit:async (title,inBackground)=>{
      const landing=landingSerial, id=await outcomes.create(title);
      line.input.value='';
      const open=!inBackground&&!retired&&landing===landingSerial&&line.root.isConnected;
      close(open);
      if(open)await openDestination({kind:'workspace',id},title);
      else if(inBackground&&!retired)void outcomeRail.load();
    }});
  const close=lineFromButton({button:$('new-outcome'),after:$('new-outcome').closest('.rail-heading'),line});
  const read=async args=>{
    if(registry&&authorityReviewPending())throw Error('The runtime changed. Review saved writing before reloading.');
    const answer=checkedView(await railListView('workspaces', args),bootstrap.instance_id);
    if(registry&&(registry.disposed||authorityReviewPending()))throw Error('The runtime changed. Review saved writing before reloading.');
    return answer;
  };
  // What a row's light is made of, read when its peek opens (item 86).
  outcomeRail=new OutcomeRail({instanceId:bootstrap.instance_id,current,host:$('workspaces'),more:$('more-workspaces'),
    retry:$('retry-workspaces'),message:$('outcomes-status'),empty:$('outcomes-empty'),read,open:openDestination,
    denied:error=>readFailure(error).kind==='forbidden',pageMax:pageMax(),painted,
    navigationCurrent:()=>{const serial=landingSerial;return()=>!retired&&landingSerial===serial;},
    readUnread:homeRows?async (item,current)=>{
      const view=(name,args)=>api.view(name,args,{readClass:'foreground',whileBusy:current})
        .then(answer=>checkedView(answer,bootstrap.instance_id));
      const topic=await readOutcomeUnread(view,bootstrap.instance_id,item.id,current);
      if(topic||!current()||!(item.build?.unread>0))return topic;
      return readBuildUnread(view,bootstrap.instance_id,item.id,current);
    }:null,
    // The home's "Archived (N)" rows: their owner brings one back from its row (item 404).
    reader:bootstrap.actor,bringBack:homeRows?item=>sendEnd(pipelineSend,item.id,'open',item.version):null});
}
// Apply the destination to the actual editor just before capture, including
// restored drafts, empty successors and replies to the viewer's own message.
function addressPrivateWriting(editor) {
  if (personPage?.dm && editor.context.topicId === personPage.dm)
    editor.edit(directAddress(personPage.id, editor.draft));
}
function topicWritingCallbacks() {
  return {
    uploads: editor => registry.sessionFor(editor).uploads,
    edit: (editor, p) => run(() => { if (registry.isCurrent(p, editor)) return registry.edited(editor); }),
    status: editor => registry.status(editor), sign: editor => registry.saveSign(editor).state, savedAt: editor => registry.savedTime(editor), needsReview, reviewState,
    paintReplyTarget: paintComposerTarget, checkReplyTarget,
    send: (editor, p, replyArchiveConfirmed, design, agentPageAddressee, whisperAddressee, sendHistory) => {
      addressPrivateWriting(editor);
      return registry.send(editor, {
        presentation: p, stay: true, replyArchiveConfirmed, design, agentPageAddressee, whisperAddressee, sendHistory, timing: beginTiming('send'),
      });
    },
  };
}

// Waiting can contain questions from shared topics before a pair has a DM.
// Start the usual registered card writer only if the reader actually replies.
let personWriting;
async function preparePersonWriting() {
  if (cardReplies) return;
  if (personWriting) return personWriting;
  personWriting = openJournal({ instanceId: bootstrap.instance_id, actor: bootstrap.actor,
    ...(bootstrap.person ? { person: true } : {}) }).then(opened => {
    if (retired || shell.peopleFenced || api.signedOut) { opened.close(); return; }
    journal = opened;
    registry = new EditorRegistry({ api, bootstrap, journal, changed,
      activity: () => cardReplies?.paint(),
      published: (editor, item) => {
        cardReplies?.published(editor, item);
        if (item.status === 'confirmed' && !retired) personPage.refresh();
      },
    });
    cardReplies = new CardReplies({ template: $('inline-composer'), registry, topic: () => null,
      offer: offerAuthor, discover, say: status, callbacks: {
        instanceId: bootstrap.instance_id, actorLabel, ...topicWritingCallbacks(),
        admits: (p, editor) => registry.isCurrent(p, editor), retry: retryCard,
        review: (editor, p, opener) => run(() => showVersions(editor, opener, p)),
        renderPending: paintSubmittedWriting,
      } });
    window.addEventListener('pagehide', () => { registry.dispose(); cardReplies.dispose(); journal.close(); });
  }).finally(() => { personWriting = null; });
  return personWriting;
}

function buildPersonPage(id, dm = null) {
  return new PersonPage({
    doc: document, id, dm, viewer: bootstrap.actor, instanceId: bootstrap.instance_id,
    current: () => !retired && !shell.peopleFenced && !api.signedOut && !topicUnavailable &&
      (!registry || !registry.disposed && !authorityReviewPending()),
    read: async (name, args) => checkedView(await api.view(name, args, { readClass: 'background' }), bootstrap.instance_id),
    send: pipelineSend, open: openDestination, refresh: () => panes.outline?.reload(new Set(['counts'])),
    withdraw: message => withdrawals.withdraw({ id: message }),
    messagesShown: () => views?.directMessages?.show(),
    nameChanged: name => inline?.setDirectName(name),
    counts: () => {
      const { unread, wait_counts, needs_you } = topic ? topicWithWaitCounts(topic) : {};
      return { unread, wait_counts, needs_you };
    },
    people: () => {
      if (panes.outline?.phone) shell.drawer?.open();
      const row = document.querySelector('#outline :is(.ol-strip,.people-wide:not([hidden])) [data-person-id][aria-current=page]');
      row?.focus();
    },
    land: () => { shell.drawer?.close(); window.scrollTo({ top: 0 }); },
    write: (topicId, person, opener) => {
      shell.drawer?.close();
      if (topicId === topic?.id) inline?.popWithRecipients([id], { returnFocus: opener, intent: 'tell' });
      else shell.write({ kind: 'topic', id: topicId }, person.name);
    },
    repaintReply: (row, label) => {
      const card = registry?.cards.get(row.message_id);
      if (card?.topic.id === row.topic_id) paintComposerTarget(label, card.editors.reply, card);
    },
    reply: (row, host, opener, current) => run(async () => {
      if (!topic) await preparePersonWriting();
      if (current()) await openScopedCardReply(row.message_id, row.topic_id, row.workspace_id, host, opener, current);
    }),
  });
}

// Choosing a person is a read. Only the pencil opens a private topic.
function initializePersonPage(route) {
  status('');
  drawFeed(false, 'topic-pending', 'inline-composer', 'topic-navigation');
  placeBrand(document.querySelector('.rail'));
  topicNavigation = new TopicNavigation({ current: route, registry: () => registry, sending: () => false,
    beforeLeave: keepNotebookRenames, navigateTarget: navigateDestination });
  shell.guard(() => registry?.hasUnprotectedWriting);
  const current = () => !retired && !shell.peopleFenced && !api.signedOut;
  configureOutcomeAnswers(current, () => panes.outline?.reload(new Set(['counts'])));
  withdrawals = new Withdrawals({ api, instanceId: bootstrap.instance_id, authority: () => bootstrap.authority, current, say: removalNotice });
  personPage = buildPersonPage(route.id);
  readyRails(null, { initialRoute: route });
  document.body.dataset.ready = 'true';
}

async function initializeOutcomePage(route) {
  if (route.kind === 'person') return initializePersonPage(route);
  // There is no topic, implicit composer or source in a selection-only view.
  if(route.kind==='create')return initializeCreationPage(route);
  if(route.kind==='opening')return initializeOpeningPage(route);
  if(route.kind==='pipeline'||route.kind==='item')return initializePipelinePage(route);
  if(route.kind==='team')return initializeTeamPage(route);
  if(route.kind==='work-through')return initializeWorkThroughPage();
  if(route.kind==='measurements')return initializeMeasurementsPage(route);
  if(route.kind==='tool')return initializeToolPage(route);
  if(route.kind==='cards')return initializeDeckPage(route);
  if(route.kind==='image')return initializeImagePage(route);
  if(!['root','workspace'].includes(route.kind))throw Error('This opening link is not available yet. Open Outcomes to choose a place.');
  // A Notebook page's link opens the page in place once the outcome's lists are
  // up; the address then names the outcome alone, as a message's link does.
  const shown=route.page?{id:route.page,revision:route.revision??null}:null;
  if(shown){route={kind:'workspace',id:route.id};shell.rename(route,location.hash);}
  status('');
  drawFeed(false,'topic-pending','inline-composer');
  $('outcome-page').hidden=false;
  topicNavigation=new TopicNavigation({current:route,registry:()=>outcomePencil?.registry,sending:()=>outcomePencil?.sending,
    beforeLeave: keepNotebookRenames,
    navigateTarget: navigateDestination });
  if(route.kind==='root') {
    // What waits on the reader, every outcome's, heads the Outcomes home only (item 86):
    // an outcome's own page says its questions once, in "Where it stands".
    waitingHost=$('waiting-on-you');
    if(attention?.last)paintWaiting(waitingHost,attention.last,(id,title)=>openDestination({kind:'topic',id},title),displayActor);
    // The home has no heading of its own: the list of outcomes is the page, and a press on one opens its home (item 835).
    document.querySelector('#main > .topic-header').hidden=true;
    $('outcomes-heading').textContent='Your outcomes';
    $('outcome-page').append($('outcome-navigation'));document.querySelector('.rail').hidden=true;
    initializeOutcomeNavigation(null,()=>{},true);
    // The page an owner lands on says when wakes are not going out.
    // With no rail, the logo block heads the main column.
    placeBrand($('main'));
    const reload=followCommits(async()=>{const loaded=await outcomeRail.load();await wakeLights.load();return loaded;});
    await reload();
    readyRails(null);
  } else {
    // The title, Team and menu share the topic header. Notes, topics and
    // tools come before outcome setup; secondary context follows (item 842).
    const side = document.createElement('div');
    side.id = 'outcome-aside';
    side.append($('outcome-tools'));
    $('outcome-page').append($('outcomes-status'),$('retry-workspaces'),$('team-invite'),$('outcome-references'),$('page-here'),$('topic-navigation'),side,$('outcome-standing'),$('outcome-purpose'),$('target-panel'),$('pipeline-line'),$('also-waiting'),$('loop-panel'),$('problems-panel'));
    const pencil = $('topic-title-rename'), current = () => !retired && shell.page === thisRun;
    const wheelHost = document.createElement('div');
    wheelHost.id = 'outcome-wheelhouse';
    $('outcome-page').prepend(wheelHost);
    configureOutcomeAnswers(current, () => outcomeWheelhouse?.refresh());
    outcomeColorPicker = new OutcomeColorPicker({ title: $('topic-title'), anchor: pencil, api, bootstrap, workspaceId: route.id, current });
    outcomeTitle = makeOutcomeTitle({ pencil, current, changed: () => run(reload) });
    const cardsHost=document.createElement('div');cardsHost.className='outcome-topic-cards';
    // Keep the shared New topic heading, but let the outline own all lists.
    for(const child of [...$('topic-navigation').children])if(!child.classList.contains('rail-heading'))child.hidden=true;
    $('topic-navigation').append(cardsHost);
    const topicCards=new OutcomeTopicCards({host:cardsHost,color:colorShown,named:displayActor,painted:values=>outcomePageLayout?.topics(values),
      selectTopic:(item,card,event,gesture)=>shell.outline?.selectCardTopic(topicCards,item,card,event,gesture)});
    outcomePageLayout=new OutcomePageLayout({host:$('outcome-page'),side,team:$('outcome-team'),cards:topicCards,reader:bootstrap.actor,color:colorShown,scope:route.id});
    colors??=new AgentColors({api,instanceId:bootstrap.instance_id,authority:()=>bootstrap.authority});
    outcomePageLayout.unlisten=colors.listen(()=>{if(!retired){topicCards.repaint();outcomePageLayout.paint();teamPanel?.paint();}});
    run(()=>colors.load('foreground'));
    const topicPencil = $('new-message').querySelector('svg')?.cloneNode(true);
    if (topicPencil) $('new-topic').replaceChildren(topicPencil);
    $('new-topic').classList.add('notebook-create');
    $('new-topic').setAttribute('aria-label', 'New topic');
    topicCards.paint(null);
    // Archived, completed or brought back (item 404): the page reads again, and once it is archived or completed the keys
    // go to Bring back on "Where it stands" (back, the target card gives them to the word that ended it).
    const targets=new OutcomeTargets({hosts:{target:$('target-panel'),loop:$('loop-panel'),problems:$('problems-panel')},workspace:route.id,reader:bootstrap.actor,read:pipelineView,send:pipelineSend,
      changed:async({state,refused})=>{await reload().catch(()=>{});if(!refused&&state!=='open')$('outcome-standing').querySelector('[data-hold="bring-back"]')?.focus();}});
    shell.guardBackgroundReload(() => outcomeTitle.hasUnprotectedWriting || purposeLine?.hasUnprotectedWriting ||
      targets.hasUnprotectedWriting);
    // Its skills and tools, and the ones it says it uses (docs/skills-and-tools.md).
    const outcomeTools=new OutcomeTools({host:$('outcome-tools'),workspace:route.id,instanceId:bootstrap.instance_id,read:pipelineView,send:pipelineSend,open:openDestination});
    // Keep the shell's rails beside this page, just as beside a topic.
    const rail=document.querySelector('.rail');rail.hidden=false;
    here={workspaceId:route.id,title:route.id,view:null,conversation:false};
    placeBrand(rail);
    const scope=outcomeScope=new OutcomeScope({workspaceId:route.id,kind:'workspace',rail,home:$('outcomes-home'),attention,open:openDestination});
    // The list of outcomes is read, not shown, for the line naming other outcomes' questions;
    // "← Outcomes" says its words when that line names fewer outcomes than its light counts.
    const paintOutcomes = (items, error, reread) => {
      const notice = $('outcomes-status'), retry = $('retry-workspaces');
      notice.hidden = !error; retry.hidden = !error;
      if (error) notice.textContent = `${readFailure(error).message} Retry outcomes.`;
      retry.onclick = () => run(reread);
      scope.alsoNamed(paintAlsoWaiting($('also-waiting'),error ? [] : items,route.id,(id,title)=>openDestination({kind:'workspace',id},title)));
      if (!permitted) $('also-waiting').hidden = true;
    };
    initializeOutcomeNavigation(route.id,paintOutcomes);
    $('outcomes-status').hidden = true; $('retry-workspaces').hidden = true;
    // Where it stands, read with the page and again on every commit.
    const outcomeChoices = workspace => outcomeHeaderChoices(workspace, {
      onboarding: () => onboarding.open(), end: key => targets.endAs(key),
    });
    const onboarding=new OnboardingPrompt({button:$('outcome-menu'),reader:bootstrap.actor,read:pipelineView,menuItems:outcomeChoices});
    let standingSerial=0;
    const stands=async workspace=>{
      const serial=++standingSerial,retry=()=>run(reload);
      try {
        const answer=checkedView(await api.view('outcome_light',{workspace_id:route.id},{readClass:'foreground'}),bootstrap.instance_id);
        if(serial===standingSerial)paintStanding($('outcome-standing'),answer,{retry,outcome:workspace.title,place:'outcome:'+route.id,open:(id,title,message,at)=>openDestination(topicTarget(id,message,at),title),
          bringBack:workspace.owner_id===bootstrap.actor?()=>targets.bringBack():null});
        return true;
      } catch {
        if(serial===standingSerial)paintStandingFailed($('outcome-standing'),retry);
        return false;
      }
    };
    // permitted: the latest read of the outcome let the reader see it.
    let refreshSerial=0,permitted=false;
    let targetReady = false;
    outcomeWheelhouse = new TopicWheelhouse({
      bootstrap, workspaceId: route.id, viewer: bootstrap.actor, read: pipelineView, openComingUp,
      authority: () => bootstrap.authority, command: (request, options) => api.command(request, options),
      status, nameOf: displayActor, openDestination, current: () => current() && permitted && !shell.peopleFenced,
      pill: id => participantPill(outcomeMembers?.find(person => person.actor_id === id) ?? { actor_id: id }),
      openDock: () => {
        outcomePageLayout.selected = null;
        topicCards.filter(null);
        outcomePageLayout.paint();
        outcomePageLayout.choose('topics');
        if (!topicCards.focus({ first: true })) $('new-topic').focus();
      },
      context: () => ({
        title: onboarding.workspace.title, participants: outcomeMembers ?? [],
        target: targetReady ? outcomeHeading(targets.view) : null,
        readOnly: Boolean(!targetReady || onboarding.workspace.end || targets.view?.reached || targets.view?.end),
      }),
    });
    const outcomeTags = bootstrap.actor_kind === 'human' ? new OutcomeTags({ host: side, anchor: $('outcome-tools'), current: () => permitted && current(),
      read: async (cursor, whileBusy) => {
        const answer = checkedView(await displayView(api, 'dossier_tag_names', { workspace_id: route.id, ...(cursor ? { cursor } : {}) },
          { readClass: 'background', whileBusy }), bootstrap.instance_id);
        if (answer.workspace_id !== route.id || !Array.isArray(answer.items)) throw Error('The outcome tags could not be read.');
        return answer;
      },
      open: (name, opener) => outcomePencil.openTag(name, opener),
    }) : null;
    outcomePencil = new OutcomePencil({ api, bootstrap, workspace: () => permitted && !retired ? onboarding.workspace : null,
      button: $('new-message'), sheet: $('new-message-sheet'), starCallbacks: composerStarCallbacks(),
      recovery: { state: reviewState, changed: invalidateComparison, open: (...args) => run(() => showVersions(...args)) },
      search: pencilSearchOptions(route.id) });
    outcomePencil.available();
    shell.guard(() => outcomePencil?.hasUnprotectedWriting === true);
    const changes = new OutcomeChanges({
      api, bootstrap, workspaceId: route.id, outcomesKey: live?.outcomes ?? null,
      current: () => !retired && shell.page === thisRun,
      onMemoryStars: typeof observeOpenNotebookStars === 'function' ? observeOpenNotebookStars : null,
      onActorChanges: items => {
        if (!items) return forYouWindow?.sourceChanged(null);
        outcomeWheelhouse.outcomeActorChanges(items);
        for (const { resource_kind: kind, resource_id: id } of items) {
          if (kind === 'file_carriers') forYouWindow?.sourceChanged(null, id);
          if (kind === 'edit' || kind === 'removal' || kind === 'withdrawal') forYouWindow?.sourceChanged(id);
        }
      },
    });
    const before = changes.baseline().catch(() => false);
    const refresh=async(dirty=null, outlineReturn=false)=>{
      if (retired) return false;
      if (!dirty) forYouWindow?.sourceChanged(null);
      dirty = dirty && permitted ? dirty : outcomeReads();
      const serial=++refreshSerial;
      status('');
      const rails = changes.notify(dirty, outlineReturn); rails.catch(() => {});
      let workspace = onboarding.workspace;
      try {
        if (dirty.has('workspace')) workspace = checkedView(await api.view('workspace',{workspace_id:route.id},{readClass:'foreground'}),bootstrap.instance_id).workspace;
      }
      catch(error) {
        if(serial!==refreshSerial||retired)return;
        if(readFailure(error).kind==='forbidden') {
          onboarding.paint(null);outcomeColorPicker.paint(null);outcomeTitle.paint(null, false);permitted=false;$('topic-title').textContent='Outcome unavailable';$('topic-description').textContent='';$('outcome-team').hidden=true;
          outcomePencil.available();
          $('topic-navigation').hidden=true;$('new-topic').disabled=true;
          // Its Notebook pages, and any open in place, go with it; a recovered read lists them again.
          $('outcome-references').hidden=true;$('page-here').hidden=true;$('outcome-standing').hidden=true;$('also-waiting').hidden=true;$('outcome-tools').hidden=true;
          outcomeWheelhouse.clear();
          outcomeTags?.clear();
          outcomePageLayout.members([]);
          shell.topicChanged();
        }
        await rails;
        throw error;
      }
      if(serial!==refreshSerial||retired)return;
      if(workspace?.id!==route.id||typeof workspace.title!=='string')throw Error('The outcome identity could not be confirmed.');
      permitted=true;
      if (dirty.has('workspace')) {
        outcomeTitle.paint(workspace, organises(workspace, bootstrap.actor));
        outcomeColorPicker.paint(workspace);
        purposeLine??=new PurposeLine({host:$('outcome-purpose'),description:$('topic-description'),
          save:(purpose,current)=>setPresence('workspace.update',{workspace_id:current.id},'workspace_revision',current.version,{purpose}).then(receipt=>{run(reload);return receipt;})});
        purposeLine.paint(workspace,organises(workspace,bootstrap.actor));
        outcomePageLayout.setPurpose(purposeLine);
        onboarding.paint(workspace);
        outcomePencil.available();
        $('workspace-name').hidden=true;enableNewTopic(workspace.id);here.title=workspace.title;
        shell.topicChanged();
      }
      if(!outcomeReferences)outcomeReferences=outcomePages(route.id,()=>run(reload));
      const jobs = [['actors',()=>refreshDirectory(true)], ['team',()=>paintTeam(workspace,()=>reload(),members=>{outcomeMembers=members;outcomePageLayout.members(members);topicCards.repaint();})], ['standing',()=>stands(workspace)], ['targets',async()=>{targetReady=await targets.load();return targetReady;}],
        ['tools',()=>outcomeTools.load()], ['tags',()=>outcomeTags?.load()], ['references',()=>outcomeReferences.load()],
        ['pipeline',()=>paintPipelineLine($('pipeline-line'),{workspace:route.id,read:pipelineView})]];
      const results = await Promise.all([rails,...jobs.filter(([key])=>dirty.has(key)).map(([,read])=>read())]);
      if (current() && permitted && serial === refreshSerial &&
          ['wheelhouse', 'workspace', 'actors', 'team', 'targets', 'topics', 'pipeline', 'standing'].some(key => dirty.has(key)))
        outcomeWheelhouse.show(wheelHost);
      return results.every(read=>read!==false);
    };
    // A commit may change the team or the outcome's revision as well as its
    // topics, and other outcomes' questions in the line above them. Back from a
    // refusal, the topics show once that commit's reads have painted what stands
    // above them (standing, target and Pipeline), so a topic
    // does not move down under a pointer as each lands.
    const reload=followCommits(async (dirty, outlineReturn)=>{
      const reads=await Promise.allSettled([refresh(dirty, outlineReturn)]);
      if(permitted)$('topic-navigation').hidden=false;
      for(const read of reads)if(read.status==='rejected')throw read.reason;
      return reads.every(read=>read.value!==false);
    },changes,before,true);
    await before;
    if (retired) return;
    readyRails(route.id, { compose: composeFromTopic, outcomeChanges: changes, outcomeList: paintOutcomes, workspaceTitle: here.title, currentWorkspaceTitle: () => here.title, readable: () => permitted, outcomeTopics: values => topicCards.paint(values), centerPane: topicCards, outcomeMenuChoice: key => {
      const choice = outcomeChoices(onboarding.workspace).find(choice => choice.key === key);
      return choice ? choice.act() !== false : false;
    } });
    await reload();
    if (current()) shell.outline?.menus.resumeTopicBatch(shell.handles);
    if (route.person && permitted && !retired && !outcomePageLayout.focusPerson(route.person)) {
      status('No Team entry is available for this person.');
    }
    if (route.act === 'outcome-rename' && current()) {
      const destination = shell.route();
      if (destination && routeKey(destination) === routeKey(route) && consumeMenuRoute(route)) {
        if (!permitted || !outcomeTitle.edit()) status('Renaming is unavailable for this outcome.');
      }
    }
    if (route.act === 'onboarding' && consumeMenuRoute(route)) {
      if (permitted && onboarding.workspace?.owner_id === bootstrap.actor) onboarding.open();
      else status('The onboarding prompt is no longer available to you.');
    }
    if(shown)run(async()=>(shown.revision?pageHere.open(await pageSource(shown),$('main')):openNotebook(shown.id,{opener:$('main')})));
    else if(notebookReturning())notebookSheetOf().resume();
  }
  document.body.dataset.ready='true';
  if (route.kind === 'workspace' && watchForYouViewport()?.matches)
    setTimeout(() => { if (!retired) void run(openForYouWindow); }, 0);
}
// The pipeline's views and commands (item 84; docs/pipeline.md).
const pipelineView = async (name, args, openingTrigger, timing) => checkedView(
  await api.view(name, args, { readClass: 'foreground', openingTrigger, timing }), bootstrap.instance_id);
// The pipeline page names each change's operation (pipeline.mjs change), so a change sent again is the same one.
function pipelineSend(kind,target,args,expected={},operation_id=crypto.randomUUID()) {
  const {authority_id,authority_epoch}=bootstrap.authority;
  return api.command({v:1,instance_id:bootstrap.instance_id,operation_id,kind,target,
    expected:{...expected,authority:{authority_id,authority_epoch}},args});
}
// The rail's Pipeline row (D19), placed by the outcome's rail between the
// topics, and read with the rail on every commit.
// loaded hears each read (a message's Add to pipeline shows only while the pipeline is on).
function pipelineSection(workspace,current,loaded=()=>{}) {
  const row=new PipelineRow({section:$('pipeline-navigation'),host:$('pipeline-links'),workspace,current,read:pipelineView,reader:bootstrap.actor});
  return {name:'pipeline',node:$('pipeline-navigation'),row,load:openingTrigger=>row.load(openingTrigger).then(read=>{loaded(read);return read;})};
}
// The rail's Skills and tools (docs/skills-and-tools.md): the outcome's own and
// those it says it uses, names only; hidden when there are none.
function skillsSection(workspace,current=null) {
  const rail=new ToolsRail({section:$('skills-navigation'),host:$('skills-links'),workspace,current,instanceId:bootstrap.instance_id,read:pipelineView,open:openDestination});
  return {name:'skills',node:$('skills-navigation'),load:()=>rail.load()};
}
// An outcome's pipeline, or one item's record in it: the rail shows this
// outcome as a topic page's does (Pipeline row, topics and
// Notebook pages); the page and the rail read again on every commit.
async function initializePipelinePage(route) {
  status('');
  drawFeed(false,'topic-pending','inline-composer');
  $('pipeline-page').hidden=false;
  topicNavigation=new TopicNavigation({current:route,navigateTarget:target=>shell.leave(routeHref(target))});
  const page=new PipelinePage({host:$('pipeline-page'),header:{eyebrow:$('workspace-name'),title:$('topic-title'),description:$('topic-description')},
    reader:bootstrap.actor,instanceId:bootstrap.instance_id,workspace:route.id,item:route.kind==='item'?Number(route.item):null,read:pipelineView,send:pipelineSend});
  enableNewTopic(route.id);
  topicRail=new TopicRail({reader:bootstrap.actor,nameOf:displayActor,pageMax:pageMax(),pages:new TopicPages(bootstrap.instance_id,route.id,null),host:$('topics'),more:$('more-topics'),
    retry:$('retry-topics'),message:$('topics-status'),...topicFolds(),key:$('topics-key'),denied:error=>readFailure(error).kind==='forbidden',
    read:async args=>checkedView(await readTopicList(railListView,args),bootstrap.instance_id),
    open:(id,title,message,at)=>openDestination(topicTarget(id,message,at),title)});
  pagesInPlace(route.id,()=>{});
  here={workspaceId:route.id,title:route.id,view:null,conversation:false};
  try { const workspace=(await pipelineView('workspace',{workspace_id:route.id})).workspace;here.title=workspace.title; } catch {}
  outcomeScope=new OutcomeScope({workspaceId:route.id,kind:'pipeline',rail:document.querySelector('.rail'),home:$('outcomes-home'),attention,open:openDestination,
    sections:[pipelineSection(route.id,route.kind==='pipeline'),{name:'topics',node:$('topic-navigation'),load:()=>topicRail.load()},skillsSection(route.id)]});
  placeBrand(document.querySelector('.rail'));
  await followCommits(async()=>(await Promise.all([outcomeScope.load(),page.load()])).every(read=>read!==false))();
  document.body.dataset.ready='true';
}
// Mount Health once per shell run. Its live and timer refreshes only read
// while the section is visible, independently of the always-on rail light.
let refreshSettingsHealth;
function showSettingsHealth() {
  if (refreshSettingsHealth) return refreshSettingsHealth();
  const ways = $('settings-dialog').querySelector('.health-ways');
  const team = new HealthTeamLink({ host: ways, instanceId: bootstrap.instance_id,
    key: () => live?.state === 'live' ? live.outcomes ?? null : null,
    read: async args => checkedView(await api.view('workspaces', args, { readClass: 'foreground' }), bootstrap.instance_id) });
  if (bootstrap.people_admin === true) {
    const people = document.createElement('a');
    people.className = 'work-through-link';
    people.href = routeHref({kind: 'people'});
    people.textContent = 'People';
    people.setAttribute('aria-label', 'Open People settings');
    people.onclick = event => followPlainLink(event, () => $('settings-people').click());
    team.toggle.after(people);
  }
  const current = () => !retired && !api.signedOut && deviceSettings.showing('Health');
  const page = new HealthPage({host:$('health-page'),feed:()=>live?.state??null,current,
    control:(actor_id,desired,revision)=>api.command({v:1,instance_id:bootstrap.instance_id,operation_id:crypto.randomUUID(),
      kind:'agent.execution',target:{actor_id},args:{desired},expected:{execution_revision:revision,authority:{authority_id:bootstrap.authority.authority_id,authority_epoch:bootstrap.authority.authority_epoch}}}),
    read:async()=>checkedView(await api.view('health',{},{readClass:'foreground'}),bootstrap.instance_id)});
  page.refresh = reloader(() => page.load());
  refreshSettingsHealth = () => {
    void team.refresh();
    return page.refresh();
  };
  const refresh = () => {
    if (current() && document.visibilityState === 'visible') run(refreshSettingsHealth);
  };
  live?.listen(event => {
    if (!current()) return;
    page.heard(event);
    if (refreshesContent(event) || refreshesReading(event)) refresh();
    else if (event.state === 'down' && document.visibilityState === 'visible') void team.refresh();
  });
  document.addEventListener('visibilitychange', refresh);
  return page.refresh();
}
async function initializeWorkThroughPage() {
  status('');
  drawFeed(false,'topic-pending','inline-composer','topic-navigation');
  document.querySelector('.rail').hidden=true;
  const back=document.createElement('a');
  back.className='work-through-link';
  back.href=routeHref({kind:'health'});
  back.textContent='← Health';
  $('main').prepend(back);
  $('topic-title').textContent='Work through Theseus';
  const host=$('work-through-page');
  host.hidden=false;
  let readClass='foreground';
  const page=new WorkThroughPage({host,
    view:async(name,args,signal)=>checkedView(await api.view(name,args,{readClass,signal}),bootstrap.instance_id)});
  window.addEventListener('pagehide',event=>event.persisted ? page.pause() : page.dispose());
  window.addEventListener('pageshow',event=>{if(event.persisted)void page.refresh();});
  await page.refresh();
  readClass='background';
  document.body.dataset.ready='true';
}

function closeSettingsPeople() {
  if (!peopleAdminPage) return;
  stopPeopleAdminSessionCheck?.();
  stopPeopleAdminSessionCheck = null;
  peopleAdminPage.leave();
  peopleAdminPage = null;
  const host = $('settings-directory'), add = $('settings-add-person');
  host.replaceChildren();
  // Remove the temporary renewal cover only after clearing private rows.
  // The next dialog can then search the standard titles before loading People.
  host.hidden = add.hidden = false;
  add.onclick = null;
  add.setAttribute('aria-expanded', 'false');
}

function showSettingsPeople(person) {
  if (bootstrap.people_admin !== true || api.signedOut) return;
  if (peopleAdminPage) return peopleAdminPage.ready;
  const host = $('settings-directory'), add = $('settings-add-person');
  host.hidden = add.hidden = false;
  const page = peopleAdminPage = new PeopleAdminPage({
    host, add, person, instanceId: bootstrap.instance_id, read: pipelineView,
    readReceipt: operation_id => api.view('operation', { operation_id }, { readClass: 'foreground' }),
    send: (kind, target, args, operation) => pipelineSend(kind, target, args, {}, operation),
    current: () => peopleAdminPage === page && $('settings-dialog').open && !retired && !api.signedOut,
  });
  const cover = hidden => {
    if (!page.current()) return;
    host.hidden = add.hidden = hidden;
    deviceSettings.refreshSearch();
  };
  let stopListening, timer, checking;
  const needsCheck = () => page.current() && document.visibilityState === 'visible' && (!live?.connected || host.hidden);
  async function checkSession() {
    if (!needsCheck() || checking) return;
    const controller = checking = new AbortController();
    try {
      // A refused bearer can also mean the listener restarted. Keep the
      // roster covered while renewal determines whether the session ended.
      const options = { passiveSession: true, signal: controller.signal,
        onRefused: () => cover(true) };
      const result = api.peopleChecking ? await checkPeopleIdentity('passive', options) : await renewal.renew(options);
      if (result && !api.peopleChecking && host.hidden) cover(false);
    } finally {
      checking = null;
      scheduleCheck();
    }
  }
  function scheduleCheck() {
    clearTimeout(timer);
    if (needsCheck() && !checking) timer = setTimeout(() => void checkSession(), 30000);
  }
  if (bootstrap.person) {
    stopListening = live?.listen(event => {
      if (event.kind === 'state') scheduleCheck();
      if (event.kind === 'refused') void checkSession();
    });
    document.addEventListener('visibilitychange', scheduleCheck);
    scheduleCheck();
    stopPeopleAdminSessionCheck = () => {
      clearTimeout(timer);
      checking?.abort();
      stopListening?.();
      document.removeEventListener('visibilitychange', scheduleCheck);
    };
  }
  page.ready = page.load();
  return page.ready;
}

function agentCardMessageActions(workspace, current, topicId = null) {
  const reply = (item, opener, answered) => run(() => item.topic_id === topic?.id
    ? replyToChoice(item.wait, opener, answered)
    : openDestination({ ...topicTarget(item.topic_id, item.message_id), land: 'question' }, item.topic_title, opener));
  return {
    topicId, current, reply,
    ask: (actor, opener) => {
      if (!current()) return;
      if (topicId && topic?.id === topicId) {
        if (closeTopicAgents(false)) inline?.popAgentCardAsk(actor, $('new-message'));
      } else run(() => openDestination(
        { kind: 'conversation', id: workspace, act: 'agent-ask', choice: actor }, 'Conversation', opener));
    },
    openForYou: opener => run(async () => {
      const panel = await openForYouWindow({ teamWorkspace: workspace });
      if (current() && opener.isConnected) return panel?.openOutcome(opener);
    }),
  };
}

function learnForYouThumb(receipt, item) {
  if (receipt.kind === 'message.thumb') forYouWindow?.noteThumb(receipt.result, revisionOf(item));
}

// The Outcome and Team pages can both open For you without a topic.
// Give their controls a fresh owner even when a topic just retired.
function configureOutcomeAnswers(current, wheelhouseChanged) {
  const refresh = () => { forYouWindow?.refresh(0); attention?.refresh(); wheelhouseChanged?.(); };
  if (wheelhouseChanged) {
    configureQuestionStates(null);
    configureCoverAnswers(() => ({ reactions, changed: refresh }));
  }
  const authority = () => bootstrap.authority;
  reactions = new Reactions({
    api, instanceId: bootstrap.instance_id, viewer: bootstrap.actor, doc: document, authority, current,
    committed: learnForYouThumb, recorded: refresh, resolved: refresh,
  });
  const choices = new AskChoices({ api, instanceId: bootstrap.instance_id, human: bootstrap.actor_kind === 'human', authority, current, refresh,
    choiceFollowUp: wikiChoiceFollowUp });
  configureAskChoices(() => choices);
}

async function initializeTeamPage(route, resume = takeAgentsReload(routeKey(route))) {
  let openingTiming = beginTiming('agents_open');
  status('');
  drawFeed(false, 'topic-pending', 'inline-composer', 'topic-navigation');
  document.querySelector('.rail').hidden = true;
  $('topic-people').hidden = true;
  $('topic-title').textContent = 'Team';
  document.body.dataset.teamPage = '';
  const host = $('team-page');
  host.hidden = false;
  const current = () => !retired && !shell.peopleFenced && !api.signedOut;
  let TeamCardViews;
  const moduleLoaded = timingCall(openingTiming, 'span', 'module_load');
  try { ({ TeamCardViews } = await loadTeamCardViews(shell, current)); }
  catch (error) {
    finishUnpainted(openingTiming, 'agents_grid_dom');
    if (!current()) return;
    const notice = node('div');
    host.replaceChildren(notice);
    showTeamLoadFailure(notice, {
      updated: error.updated, words: 'Agents could not open.', backLabel: '‹ Outcome',
      back: () => shell.leave(routeHref({ kind: 'workspace', id: route.id })),
      retry: () => { host.replaceChildren(); run(() => initializeTeamPage(route, resume)); },
      reload: () => reloadAgents(routeKey(route), resume ?? {}),
    });
    document.body.dataset.ready = 'true';
    return;
  } finally { timingCall(moduleLoaded, 'call'); }
  if (!current()) { finishUnpainted(openingTiming, 'agents_grid_dom'); return; }
  const messageActions = agentCardMessageActions(route.id, current);
  configureOutcomeAnswers(current);
  const cards = new TeamCardViews({ host, workspace: route.id, reader: bootstrap.actor, messageActions, wheelhouse: true,
    openPdf: (attachment, source) => api.openPdfPreview(bootstrap.instance_id, attachment, source, document),
    readImage: async (attachment, source) => (await api.media(bootstrap.instance_id, attachment, source)).blob,
    read: async (name, args) => checkedView(await api.view(name, args, {readClass: 'background'}), bootstrap.instance_id) });
  colors ??= new AgentColors({ api, instanceId: bootstrap.instance_id, authority: () => bootstrap.authority });
  const page = new TeamPage({ bootstrap, personChoice, host, workspace: route.id, member: route.member, cards, current, backHost: $('workspace-name'), color: colorShown, agentColors: colors, createAgent: { api, bootstrap },
    changeAgentTopic: setAgentTopicPresence,
    shell, reloadAfterUpdate: () => reloadAgents(routeKey(route), { creation: true, outside: page.outside }),
    openAgentDay: (row, { waiting, opener }) => {
      if (!cards.prepareToLeave()) return;
      return run(() => openDestination({
        kind: 'conversation', id: route.id, member: row.actor_id, ...(waiting && { wait: waiting }),
      }, displayActor(row.actor_id), opener));
    },
    read: (name, args, timing) => pipelineView(name, args, undefined, timing),
    reload: () => teamRefresh.afterAction(), send: pipelineSend,
    add: (actor_id, workspace_revision, operation) => pipelineSend('workspace.member_set', { workspace_id: route.id },
      { actor_id, present: true }, { workspace_revision }, operation) });
  teamRefresh = followTeamCommits({ load: () => {
    const timing = openingTiming;
    openingTiming = null;
    return page.load(timing);
  }, live, onError: failed });
  const stop = teamRefresh.dispose;
  teamRefresh.dispose = () => { stop(); page.stopFilterResize(); cards.dispose(); };
  shell.guard(() => cards.holdsRetirement());
  colors.listen(() => { if (!retired) page.paintIdentityColors(); });
  await Promise.all([colors.load('foreground').catch(() => {}), teamRefresh.refresh(), directoryRead?.catch(() => {})]);
  finishUnpainted(openingTiming, 'agents_grid_dom');
  openingTiming = null;
  if (!current()) return;
  // A late directory can disambiguate an agent as well as a person.
  page.refreshIdentityNames();
  if (resume?.outside && page.answer) page.additions?.focus();
  if (resume?.creation || route.newAgent) await page.openCreation();
  document.body.dataset.ready = 'true';
}

function beginWikiChoice() {
  const landing = ++landingSerial;
  topicNavigation?.cancelPending();
  return () => landing === landingSerial && !retired && !topicUnavailable;
}

function resumeDossierReturn() {
  const view = singleDossier;
  if (!view?.enabled) return;
  if (view.returning && !view.root) run(() => startSingleDossier({ serial: landingSerial, saved: view.returning.place }));
  else view.notify();
}

function openFeedTab(explicit) {
  const fromKnowledge = Boolean(topicKnowledgeHost);
  if (closeTopicKnowledge() === false) return false;
  beginWikiChoice();
  const opener = topicAgents?.opener;
  const restore = opener?.isConnected && opener !== $('topic-team-link');
  if (!closeTopicAgents(Boolean(restore), { switchingTabs: true })) return false;
  rememberTopicView(topicTarget(topic.id), explicit);
  resumeDossierReturn();
  if (!restore) window.scrollTo({
    top: fromKnowledge && topicTabScroll?.topic === topic.id ? topicTabScroll.feed : 0,
    behavior: 'instant',
  });
  return true;
}

function openAgentsTab(opener, explicit = true) {
  if (closeTopicKnowledge() === false) return false;
  beginWikiChoice();
  if (topicAgents) {
    if (explicit && !desktopTopicBar?.active) return closeTopicAgents();
    if ((topicAgents.day || topicAgents.directMember) && !closeTopicAgents(false, { switchingTabs: true })) return false;
  }
  participantsPanel.toggle(false, false);
  const opening = run(() => showTopicAgents({ opener }));
  // The pane is mounted before the roster loads. A late response cannot
  // write a history entry after the reader has chosen another tab.
  if (topicAgents) rememberTopicView(topicAgentsTarget(topic.id), explicit);
  return opening;
}

function rememberTopicView(route, explicit = false) {
  const navigation = topicNavigation, landing = landingSerial;
  if (!navigation) return;
  const current = () => !retired && topic?.id === route.id && landingSerial === landing;
  shell.rememberTopicView(route, {
    explicit, current, remembered: () => { navigation.current = route; },
  });
}

async function readWikiAddress(route) {
  const { readWikiLink } = await import('./wiki-links.mjs');
  return readWikiLink(route, async (name, args) => checkedView(
    await api.view(name, args, { readClass: 'foreground' }), bootstrap.instance_id));
}

async function paintClosedWikiAddress(host, current = () => !retired) {
  const [{ loadWikiFrameStyle }, { paintWikiLinkNotice }] = await Promise.all([
    import('./wiki-page-frame.mjs'), import('./wiki-links.mjs'),
  ]);
  await loadWikiFrameStyle(document);
  if (!current()) return;
  const frame = node('div', null, 'wiki-page-frame wiki-link-frame');
  paintWikiLinkNotice(frame);
  host.replaceChildren(frame);
  host.hidden = false;
}

async function openWikiAddress(route, current, access = null, explicit = false, fromTab = false) {
  if (!current() || api.signedOut || shell.peopleFenced || authorityReviewPending() ||
      topicKnowledge?.canLeave() === false) return false;
  const state = route.wiki ? access ?? await readWikiAddress(route) : null;
  if (!current()) return false;
  if (reader?.dialog.open) {
    await reader.close();
    if (reader.dialog.open || !current()) return false;
  }
  const restoreScroll = fromTab && !route.wiki;
  await showTopicKnowledge(restoreScroll);
  if (!current()) return false;
  // An earlier arrival can lose its place while the Knowledge module loads.
  if (!topicKnowledge && !topicKnowledgeOpening) await showTopicKnowledge(restoreScroll);
  const knowledge = topicKnowledge;
  const attached = () => current() && topicKnowledge === knowledge && knowledge?.active();
  if (!attached()) return false;
  const leavingSubview = !knowledge.atOverview;
  if (knowledge.fileDiscussions && (!await knowledge.closeFileDiscussion() || !attached())) return false;
  if (state === 'closed') {
    if (!await knowledge.showClosedWikiAddress(paintClosedWikiAddress, attached)) return false;
  } else if (!route.wiki) {
    if (!knowledge.closeWiki(false)) return false;
    if (knowledge.factsOpen) knowledge.showFacts(false, false);
    if (fromTab && leavingSubview) window.scrollTo({ top: 0, behavior: 'instant' });
  } else {
    let wiki;
    try {
      ({ wiki } = await knowledge.view('knowledge_wiki', { wiki_id: route.wiki }));
    } catch (error) {
      if (!attached()) return false;
      if (error.details?.error?.code !== 'FORBIDDEN') throw error;
      if (!await knowledge.showClosedWikiAddress(paintClosedWikiAddress, attached)) return false;
      rememberTopicView(route, explicit);
      return true;
    }
    if (!attached()) return false;
    if (wiki?.id !== route.wiki || wiki.topic_id !== route.id) throw Error('The wiki link could not be confirmed.');
    const frame = await knowledge.openWiki(wiki, null, false, attached, false, {
      initialOverview: state !== 'deleted' && !route.wikiPage,
    });
    if (!attached() || !frame?.active()) return false;
    if (state === 'deleted') {
      if (!await frame.showLinkNotice(route.wikiPage, attached)) return false;
    } else if (route.wikiPage) {
      if (!await frame.openPage(route.wikiPage, true, null, route.wikiSection ?? null, true, { current: attached, explicit })) return false;
    } else if ((frame.pageId || frame.proposalOpening || !frame.overviewDrawn || frame.awaitingWikiDestination) &&
        !await frame.openOverview({ current: attached, explicit })) return false;
  }
  if (!attached()) return false;
  rememberTopicView(route, explicit);
  return true;
}

function closeTopicKnowledge(force = false) {
  if (!force && topicKnowledge?.canLeave() === false) return false;
  topicKnowledgeOpening = null;
  const host = topicKnowledgeHost;
  if (!host) return true;
  if (!force && topicTabScroll && topicTabScroll.topic === topic?.id) {
    if (topicKnowledge?.atOverview) topicTabScroll.knowledge = window.scrollY;
    topicTabScroll.expandedResources = panes.things?.knowledgeResourceExpansion();
  }
  topicKnowledgeHost = null;
  for (const key of ['knowledge', 'knowledge_card', 'wiki_discussions', 'wiki_documents', 'wiki_photos'])
    freshness?.forget(key);
  panes.things?.unmountKnowledgeResources();
  if (topicKnowledge) {
    if (topicKnowledge.invalidated) desktopTopicBar?.setKnowledgeCount(null);
    topicKnowledge.dispose();
  } else {
    host.hidden = true;
    host.replaceChildren();
  }
  topicKnowledge = null;
  delete document.body.dataset.topicKnowledge;
  syncForYouDossier();
  desktopTopicBar?.select('feed');
  if (!force) panes.things?.shown();
  return true;
}

function knowledgeControls(current) {
  return {
    current, pressHold, beginTiming, actorName: displayActor, pendingActions: pendingKnowledgeActions ??= new Map(),
    wikiWriting: {
      api, bootstrap,
      notebookSheet: wikiNotebookSheet, wikiPagePinItems,
      tell: (wiki, page, options) => {
        if (current() && topic?.id === wiki.topic_id && !outcomeReached && !authorityReviewPending()) {
          inline?.popWikiMessage(wiki, page, options);
        }
      },
      tellTopicKeeper: (keeper, opener) => {
        if (current() && !outcomeReached && !authorityReviewPending()) inline?.popAddressed(keeper.id, 'tell', opener);
      },
      watchNoteTopic: (id, changed) => live?.listen(event => {
        if (topic?.id !== id && refreshesContent(event)) changed();
      }),
    },
    read: async (name, args, signal, whileBusy, readClass = 'foreground', timing) => {
      const options = { readClass, signal, whileBusy, timing };
      const list = ['knowledge', 'knowledge_wikis', 'outcome_knowledge_facts', 'outcome_knowledge_wikis',
        'outcome_knowledge_pages', 'dossier_tag_names'].includes(name);
      return checkedView(await (list ? displayView(api, name, args, options) : api.view(name, args, options)), bootstrap.instance_id);
    },
    envelope: command => {
      const { authority_id, authority_epoch } = bootstrap.authority;
      return { v: 1, instance_id: bootstrap.instance_id, ...command,
        expected: { ...command.expected, authority: { authority_id, authority_epoch } } };
    },
    send: command => api.command(command),
    openSource: (source, opener) => run(async () => {
      const attached = () => current() && opener.isConnected;
      if (source.kind === 'page') {
        const passage = source.revision && (source.text || source.line_start && source.line_end) ? source : null;
        if (attached()) await openNotebook(source.ref, { opener, passage });
        return;
      }
      if (source.kind === 'message') {
        const ref = { kind: 'message', id: source.ref };
        if (topic && views) {
          if (attached()) await openSource(ref, opener, null, 'reply', null, { still: attached });
          return;
        }
        const answer = checkedView(await api.view('source', ref, { readClass: 'foreground', whileBusy: attached }), bootstrap.instance_id);
        if (!attached()) return;
        if (!answer.topic_id || answer.source_ref?.id !== source.ref || answer.withheld || answer.removal || answer.withdrawal) {
          stayedWhy('The source message is no longer available.');
          return;
        }
        await openDestination({ kind: 'topic', id: answer.topic_id, message: source.ref, land: true }, source.label, opener);
        return;
      }
      const sourceRef = source.source_ref;
      return openAttachment(opener, {
        name: source.label || source.ref, current: attached, notice: error => { if (error) stayedWhy(error); },
        read: async () => {
          const answer = checkedView(await api.view('media', {
            media_id: source.ref, ...(sourceRef ? { source_ref: sourceRef } : {}),
          }, { readClass: 'foreground', whileBusy: attached }), bootstrap.instance_id);
          if (!attached() || answer.media_id !== source.ref) throw Error('The file is no longer available here.');
          const attachment = { ...answer, id: answer.media_id };
          // The same as Files: a PDF shows in the tab, and so does a picture. Anything else keeps its Download page.
          if (answer.content_type === 'application/pdf' && sourceRef) {
            return { preview: tab => api.openPdfPreview(bootstrap.instance_id, attachment, sourceRef, document, tab) };
          }
          const { blob, inline } = await api.media(bootstrap.instance_id, attachment, sourceRef, { messagePicture: true });
          return { blob, name: answer.name, picture: inline };
        },
      });
    }),
  };
}

async function openKnowledgePost(id, current) {
  if (!id || !current() || !openFeedTab(true)) return;
  const openCenter = captureCenterPost(topic.id, current);
  if (!openCenter) return landOnMessage(id, { exact: true, highlight: true, current });
  if (await openCenter(id) && current()) {
    const card = cardIn(messageEntries.get(id));
    if (card?.getClientRects().length) lightWaitingCard(card);
  }
}

function showTopicKnowledge(restoreScroll = false) {
  if (topicKnowledgeOpening) return topicKnowledgeOpening;
  if (topicKnowledge || !topic || retired || topicUnavailable || shell.peopleFenced || api.signedOut ||
      authorityReviewPending() || !closeTopicAgents(false, { switchingTabs: true })) return;
  participantsPanel?.toggle(false, false);
  closeWindowAgentCard();
  panes.things?.leave();
  if (topicTabScroll?.topic !== topic.id) topicTabScroll = { topic: topic.id, feed: 0, knowledge: 0 };
  if (!topicKnowledgeHost) topicTabScroll.feed = window.scrollY;
  const scrollTop = restoreScroll ? topicTabScroll.knowledge : 0;
  const host = topicKnowledgeHost = $('topic-knowledge');
  const status = node('p', 'Opening Knowledge…', 'knowledge-status');
  status.setAttribute('role', 'status');
  host.replaceChildren(status);
  host.hidden = false;
  document.body.dataset.topicKnowledge = '';
  syncForYouDossier();
  desktopTopicBar?.select('knowledge');
  window.scrollTo({ top: 0, behavior: 'instant' });
  const topicId = topic.id, access = listAccessEpoch, landing = landingSerial;
  const placeCurrent = () => topic?.id === topicId && listAccessEpoch === access &&
    !retired && !topicUnavailable && !shell.peopleFenced && !api.signedOut && !authorityReviewPending();
  const stillOpening = () => topicKnowledgeOpening === opening && landingSerial === landing && placeCurrent();
  const opening = import('./topic-knowledge.mjs').then(({ TopicKnowledge, KnowledgePaste }) => {
    if (!stillOpening()) return;
    const current = () => topicKnowledge === shown && placeCurrent();
    const controls = knowledgeControls(current);
    const outcome = topic.kind === 'conversation';
    let keeper, researcher;
    const shown = new TopicKnowledge({
      host, topic, ...controls, discussion: wikiDiscussionControls(current),
      discussResource: !outcome && !topic.archived && !topic.replaced_by && !outcomeReached ? (resource, opener) => {
        if (!current() || outcomeReached || topic.archived || topic.replaced_by || !inline?.admits() ||
            inline.editor.context.topicId !== topicId) return;
        inline.popResource(resource, opener, (id, writingCurrent) => {
          if (current()) return openKnowledgePost(id, () => placeCurrent() && writingCurrent());
        });
      } : null,
      outcome: outcome ? {
        makePage: notebookCreator,
        openPage: (id, opener) => run(() => openNotebook(id, { opener })),
        openTag: bootstrap.actor_kind === 'human' ? (name, opener) => {
          if (!current()) return;
          inline?.pop('search', { returnFocus: opener });
          if (!$('new-message-sheet').open) return;
          inline?.search?.setEverywhere(false);
          inline?.search?.chooseTag(name);
        } : null,
      } : null,
      beginWikiChoice,
      rememberWiki: (wiki, page, explicit) => {
        if (!current()) return;
        // A foreign Wiki can open in this Knowledge tab, but its link belongs to its own topic.
        const route = wiki?.topic_id === topicId ? topicWikiTarget(topicId, wiki.id, page) : topicWikiTarget(topicId);
        rememberTopicView(route, explicit);
      },
      destinations: async () => (await readPencilOutcomes(current))?.rows ?? [],
      updateCount: value => desktopTopicBar?.setKnowledgeCount(value),
      updateKeeper: outcome ? null : id => {
        if (!current()) return;
        keeper = id;
        desktopTopicBar?.setKnowledgePeople(keeper, researcher);
      },
    });
    topicKnowledge = shown;
    const sections = shown.outcomeSections;
    if (!outcome && panes.things && bootstrap.actor_kind === 'human') {
      shown.paste = new KnowledgePaste(shown, panes.things, {
        writable: () => !topic.archived && !topic.replaced_by && !outcomeReached && !registry.disposed,
        openPage: id => openNotebook(id, { opener: shown.homeSearch.root }),
        openedPage: openedNotebook,
      });
    }
    const resources = panes.things?.mountKnowledgeResources(shown, topicTabScroll.expandedResources,
      () => shown.paste?.refresh());
    if (sections) {
      const changes = new OutcomeChanges({ api, bootstrap, workspaceId: topic.workspace_id, current });
      const baseline = changes.baseline().catch(() => false);
      const refresh = reloader(async () => {
        await baseline;
        if (!current()) return true;
        try {
          const { dirty, accept } = await changes.next();
          const updated = await Promise.all([
            dirty.has('knowledge') ? shown.reread(shown.view.bind(shown)) : null,
            dirty.has('references') ? sections.loadPages() : null,
            dirty.has('tags') ? sections.tags?.load() : null,
          ]);
          if (updated.some(result => result === false)) return false;
          accept();
          return true;
        } catch (error) {
          if (current() && readFailure(error).kind === 'forbidden') closeTopicKnowledge(true);
          return false;
        }
      });
      sections.stopWatching = live?.listen(event => {
        if (current() && refreshesContent(event)) void refresh();
      });
    }
    return Promise.all([shown.load(), shown.loadWikis(), sections?.loadPages(), sections?.tags?.load()]).then(async () => {
      if (!current()) return;
      if (!outcome) void controls.read('knowledge_wiki_setup', { topic_id: topicId }, shown.abort.signal, current, 'background')
        .then(answer => {
          if (!current() || answer.topic_id !== topicId) return;
          researcher = answer.research_agent?.id;
          desktopTopicBar?.setKnowledgePeople(keeper, researcher);
        }).catch(() => {});
      if (!scrollTop) return;
      await resources;
      if (stillOpening() && window.scrollY === 0) window.scrollTo({ top: scrollTop, behavior: 'instant' });
    });
  }).catch(error => {
    if (!stillOpening()) return;
    if (topicKnowledge) throw error;
    status.textContent = 'Couldn’t open Knowledge. Try again.';
    const retry = node('button', 'Retry', 'knowledge-more');
    retry.type = 'button';
    retry.onclick = () => run(showTopicKnowledge);
    host.replaceChildren(status, retry);
  }).finally(() => {
    if (topicKnowledgeOpening !== opening) return;
    if (!topicKnowledge && !stillOpening()) closeTopicKnowledge();
    else topicKnowledgeOpening = null;
  });
  topicKnowledgeOpening = opening;
  return opening;
}

function closeTopicAgents(restore = true, { force = false, switchingTabs = false, landing = false } = {}) {
  if (force) for (const toast of document.querySelectorAll('[data-agent-undo-pin]')) toast.remove();
  const showing = topicAgents;
  if (!showing) return true;
  if (!force) {
    if (showing.day?.inlineSetup?.prepareToLeave() === false || showing.cards?.prepareToLeave() === false) return false;
    showing.page?.management?.pinUndoBefore(showing.host);
  }
  topicAgents = null;
  showing.refresh?.dispose();
  showing.day?.dispose();
  showing.cards?.dispose();
  showing.page?.stopFilterResize();
  showing.page?.closeSheet();
  showing.host.replaceChildren();
  showing.host.classList.remove('topic-agents-page');
  showing.host.hidden = true;
  delete document.body.dataset.topicAgents;
  delete document.body.dataset.agentDay;
  syncForYouDossier();
  if (!force && showing.returnToTeam && topic?.id) shell.rename({ kind: 'topic', id: topic.id }, location.hash);
  if (!force && !switchingTabs && topicNavigation?.current?.view === 'agents') rememberTopicView(topicTarget(topic.id), true);
  const toggle = $('topic-team-link');
  toggle.setAttribute('aria-expanded', 'false');
  desktopTopicBar?.setAgents(false);
  if (!force) {
    refreshTopicPillActions();
    paintNewAbove();
    paintNewBelow();
  }
  if (!force && !switchingTabs && !landing) resumeDossierReturn();
  if (!restore) return true;
  window.scrollTo({ top: showing.scroll, behavior: 'instant' });
  const focus = showing.opener?.isConnected ? showing.opener : toggle;
  focus.focus({ preventScroll: true });
  if (focus.matches('.message-card')) lightWaitingCard(focus);
  return true;
}

async function showMessageAuthorCard(item, name, card) {
  const outside = item.outside === true ? item : outsidePerson(item.author_id);
  if (outside) return showOutsideAgentCard(item.author_id, item.topic_id, name);
  const source = views, access = listAccessEpoch, gesture = readingGesture;
  const author = name.closest('.message-author');
  const selector = name.classList.contains('delegated-for') ? '.delegated-for' : '.author-name';
  const anchor = () => author?.querySelector(`:scope > ${selector}`);
  if (outcomeMembers === null) await refreshMembers();
  if (views !== source || access !== listAccessEpoch || gesture !== readingGesture || !anchor()?.isConnected) return;
  if (agentHasWindowCard(item.author_id)) {
    openWindowAgentCard(item.author_id, anchor);
  } else {
    await showTopicAgents({ member: item.author_id, opener: card, sourceName: displayActor(item.author_id) });
  }
}

let outsideInvite = null, outsideInviteOpening = 0;

function mayInviteOutsideAgent(record) {
  return Boolean(record && record.kind !== 'conversation' && record.owner_id === bootstrap.actor &&
    bootstrap.actor_kind === 'human' && !retired && !topicUnavailable &&
    !shell.peopleFenced && !api.signedOut && !authorityReviewPending());
}

function closeOutsideInvite() {
  outsideInviteOpening += 1;
  outsideInvite?.dismiss();
}

async function openOutsideAgentInvite(targetTopic, anchor, person = null) {
  if (!mayInviteOutsideAgent(targetTopic) || !anchor?.isConnected) return;
  closeOutsideInvite();
  const opening = outsideInviteOpening;
  const origin = topic?.id, access = listAccessEpoch, activeApi = api;
  const current = () => opening === outsideInviteOpening && origin === topic?.id &&
    access === listAccessEpoch && activeApi === api && anchor.isConnected && mayInviteOutsideAgent(targetTopic);
  const read = async (view, args) => checkedView(
    await activeApi.view(view, args, { readClass: 'foreground' }), bootstrap.instance_id);
  const target = targetTopic.id;
  let reissueTopic = person ? (await read('topic', { topic_id: target })).topic : null;
  if (!current() || reissueTopic && !mayInviteOutsideAgent(reissueTopic)) return;
  const owned = person ? await read('outside_agent', { agent_id: person.actor_id }) : null;
  if (!current()) return;
  if (person && (owned?.agent_id !== person.actor_id || owned.topic_id !== target ||
      owned.invited_by !== bootstrap.actor || (owned.revoked_at == null && owned.last_seen != null))) return;
  closeOutsideAgentCard();
  outsideInvite = new OutsideAgentInvite({
    anchor, topicId: target, title: targetTopic.title, person, email: owned?.tailnet_login, current,
    closed: () => {
      if (opening === outsideInviteOpening) outsideInviteOpening += 1;
      outsideInvite = null;
    },
    send: async attempt => {
      if (!current()) throw Error('This topic is no longer available.');
      const replacement = attempt.person;
      const kind = replacement ? 'outside_agent.reissue' : 'outside_agent.invite';
      if (!attempt.operation) {
        const latest = reissueTopic ?? (await read('topic', { topic_id: target })).topic;
        if (!current() || latest.id !== target || !mayInviteOutsideAgent(latest) ||
            !Number.isSafeInteger(latest.version)) throw Error('This topic is no longer available.');
        attempt.revision = latest.version;
        attempt.operation = crypto.randomUUID();
      }
      const operation = attempt.operation;
      const args = replacement ? { tailnet_login: attempt.login }
        : { name: attempt.name + ' agent', owner_label: attempt.name, tailnet_login: attempt.login };
      const receipt = await pipelineSend(kind, replacement ? { agent_id: replacement.actor_id } : { topic_id: target },
        args, { topic_revision: attempt.revision }, operation);
      if (receipt?.instance_id !== bootstrap.instance_id || receipt.operation_id !== operation || receipt.kind !== kind)
        throw Error('The reply did not confirm this request.');
      if (receipt.status === 'rejected') {
        const error = reissueTopic && receipt.error?.code === 'REVISION_CONFLICT'
          ? 'The topic changed. Close this sheet and reopen it to check the saved email.'
          : receipt.error?.message || 'Theseus refused the request.';
        return { error };
      }
      const { onboarding_token: token, ...result } = receipt.result ?? {};
      const agent = replacement ? result : result.agent;
      const actor = replacement ? agent?.agent_id : agent?.id;
      if (receipt.status !== 'committed' || !actor || agent.topic_id !== target || agent.outside !== true ||
          (replacement && actor !== replacement.actor_id) || !Number.isSafeInteger(result.onboarding_expires_at))
        throw Error('The reply did not confirm this request.');
      const version = receipt.affected?.find(row => row.kind === 'topic' && row.id === target)?.version;
      if (!Number.isSafeInteger(version)) throw Error('The reply did not confirm the topic revision.');
      if (origin === target && topic?.id === target && activeApi === api) {
        freshness?.invalidate('topic', version, true);
        freshness?.request();
      }
      // Recovery still shows the email from this operation. Require its exact
      // revision so a newer key or corrected email stays in place.
      reissueTopic = { ...targetTopic, version };
      return {
        person: { ...agent, actor_id: actor }, expires: result.onboarding_expires_at,
        token: typeof token === 'string' && token ? token : null,
      };
    },
  });
}

let outsideAgentCard = null, outsideCardOpen = 0;
function closeOutsideAgentCard(restore = false) {
  outsideCardOpen += 1;
  outsideAgentCard?.remove(restore);
  outsideAgentCard = null;
}

async function showOutsideAgentCard(id, topicId, anchor) {
  if (outsideAgentCard?.anchor === anchor) return closeOutsideAgentCard(true);
  if (!id || !topicId || retired || !anchor.isConnected) return;
  closeWindowAgentCard();
  const opening = outsideCardOpen, access = listAccessEpoch, view = views, activeApi = api;
  const current = () => outsideCardOpen === opening && !retired && views === view && access === listAccessEpoch &&
    (anchor.isConnected || outsideAgentCard?.anchor === anchor && outsideAgentCard.host.isConnected) &&
    !topicUnavailable && !shell.peopleFenced && !api.signedOut && !authorityReviewPending();
  const read = async (name, args) =>
    checkedView(await activeApi.view(name, args, { readClass: 'foreground' }), bootstrap.instance_id);
  const ownerCard = async () => {
    if (bootstrap.actor_kind !== 'human') return null;
    try {
      const person = await read('outside_agent', { agent_id: id });
      const { tailnet_login: privateLogin, ...card } = person;
      return card.agent_id === id && card.outside === true ? { ...card, actor_id: id } : null;
    } catch (error) {
      if (readFailure(error).kind === 'forbidden') return null;
      throw error;
    }
  };
  if (!current()) return;
  let record = topicId === topic?.id ? views?.participants?.find(person => person.actor_id === id && person.outside === true) : null;
  let cardTopic = topicId === topic?.id ? topic : null;
  if (!record) {
    const owned = await ownerCard();
    if (!current()) return;
    topicId = owned?.topic_id ?? topicId;
    const opened = await read('topic', { topic_id: topicId });
    if (!current() || opened.topic.id !== topicId) return;
    record = opened.participants.find(person => person.actor_id === id && person.outside === true) ?? owned;
    cardTopic = opened.topic;
  }
  if (!record || record.topic_id !== topicId || !current()) return;
  const mayCutOff = person => current() && bootstrap.actor_kind === 'human' && person.invited_by === bootstrap.actor;
  const operations = outsideRevokeOperations;
  const card = new OutsideAgentCard({
    anchor, name: displayActor(id), person: record, title: cardTopic.title, nameOf: displayActor, reader: bootstrap.actor, mayCutOff,
    mayReissue: person => mayCutOff(person) && mayInviteOutsideAgent(cardTopic),
    reissue: person => run(() => openOutsideAgentInvite(cardTopic,
      anchor.isConnected ? anchor : participantsPanel?.opener ?? document.querySelector('main'), person)),
    close: restore => { if (outsideAgentCard === card) closeOutsideAgentCard(restore); },
    revoke: async person => {
      if (outsideAgentCard !== card || !mayCutOff(person)) return null;
      const authority = { ...bootstrap.authority };
      const key = JSON.stringify([authority.authority_id, authority.authority_epoch, id]);
      const operation = operations.get(key) ?? crypto.randomUUID();
      operations.set(key, operation);
      const receipt = await pipelineSend('outside_agent.revoke', { agent_id: id }, {}, {}, operation);
      if (receipt?.operation_id !== operation || receipt?.instance_id !== bootstrap.instance_id)
        throw Error('Could not confirm the cut-off. Try again.');
      if (receipt.status === 'rejected') {
        operations.delete(key);
        throw Error(receipt.error?.message || 'Core refused to cut off this agent.');
      }
      const result = receipt.result;
      if (receipt.status !== 'committed' || result?.agent_id !== id || result.outside !== true ||
          result.topic_id !== topicId || !Number.isSafeInteger(result.revoked_at))
        throw Error('Could not confirm the cut-off. Try again.');
      operations.delete(key);
      const updated = { ...person, ...result, receiving: false };
      const owns = current() && outsideAgentCard === card;
      const version = receipt.affected?.find(change => change.kind === 'topic' && change.id === topicId)?.version;
      const showingInviteTopic = topic?.id === topicId && views?.participants;
      if (owns && showingInviteTopic && Number.isSafeInteger(version) && topic.version <= version) {
        views.participants = views.participants.map(row => row.actor_id === id ? updated : row);
        paintParticipants(topic, views.participants);
      } else if (owns) {
        const latest = await read('topic', { topic_id: topicId });
        if (outsideAgentCard !== card || !current()) return null;
        if (showingInviteTopic) {
          freshness?.invalidate('topic', latest.topic.version, true);
          freshness?.request();
        }
        const projected = latest.participants.find(row => row.actor_id === id && row.outside === true);
        return projected ?? updated;
      }
      freshness?.request();
      return owns ? updated : null;
    },
  });
  outsideAgentCard = card;
  if (mayCutOff(record)) {
    try {
      const latest = await ownerCard();
      if (current() && outsideAgentCard === card && !card.busy && card.person === record &&
          latest?.topic_id === topicId) card.paint({ ...record, ...latest });
    } catch {
      // The topic already supplied this reader with the same card fields.
    }
  }
}
const outsideRevokeOperations = new Map();

function topicAgentWaiting(actor) {
  const counts = views?.dossierPaging?.agentAttention?.waiting_by_author;
  if (!counts) return undefined;
  return Object.hasOwn(counts, actor) ? counts[actor] : null;
}

function topicAgentWaitingAt() {
  return views?.dossierPaging?.agentAttentionAt;
}

function agentHasWindowCard(actor) {
  return Boolean(actor && !actorSeatEnded(actor) &&
    outcomeMembers?.some(member => member.actor_id === actor && member.kind === 'agent'));
}

function unwireWindowAgentPill(pill) {
  for (const attribute of ['data-window-agent-trigger', 'data-window-agent-actor', 'role', 'tabindex',
    'aria-haspopup', 'aria-expanded', 'aria-label']) pill.removeAttribute(attribute);
  pill.onclick = pill.onkeydown = pill.onpointerdown = null;
}

function wireWindowAgentPill(pill, actor, anchor = () => pill) {
  if (!pill) return false;
  if (!agentHasWindowCard(actor)) {
    if (pill.hasAttribute('data-window-agent-trigger')) unwireWindowAgentPill(pill);
    return false;
  }
  pill.dataset.windowAgentTrigger = '';
  pill.dataset.windowAgentActor = actor;
  const currentAnchor = () => {
    const target = anchor();
    return target?.dataset.windowAgentActor === actor ? target : null;
  };
  pill.tabIndex = 0;
  if (pill.localName !== 'button') pill.setAttribute('role', 'button');
  pill.setAttribute('aria-haspopup', 'dialog');
  pill.setAttribute('aria-label', `Open ${displayActor(actor)}’s agent card`);
  pill.setAttribute('aria-expanded', String(windowAgentCard?.anchor() === pill));
  pill.onpointerdown = event => {
    if (event.button === 0 && event.pointerType === 'mouse') pill.setPointerCapture(event.pointerId);
  };
  pill.onclick = event => {
    event.stopPropagation();
    openWindowAgentCard(actor, currentAnchor);
  };
  if (pill.localName !== 'button') pill.onkeydown = event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        event.repeat || event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    openWindowAgentCard(actor, currentAnchor);
  };
  return true;
}

function closeWindowAgentCard(surface) {
  if (!surface || outsideInvite && surface.contains(outsideInvite.anchor)) closeOutsideInvite();
  if (windowAgentCard && (!surface || surface.contains(windowAgentCard.anchor()))) windowAgentCard.close(false);
  if (!surface || outsideAgentCard && surface.contains(outsideAgentCard.anchor)) closeOutsideAgentCard();
}

let readAgentDetails;
function readTopicAgentCard(name, args, options) {
  readAgentDetails ??= teamCardReader(
    async (view, scope, signal) => checkedView(await api.view(view, scope, { readClass: 'background', signal }), bootstrap.instance_id),
    () => !live?.connected || live.seq == null || authorityReviewPending() ? null
      : JSON.stringify([topic?.id, listAccessEpoch, api.peopleCheckVersion, live.opened,
        live.browserVersions?.content ?? live.seq]),
  );
  return readAgentDetails(name, args, options);
}

function openWindowAgentCard(actor, anchor) {
  const topicId = topic?.id, workspace = topic?.workspace_id, access = listAccessEpoch;
  if (windowAgentCard && windowAgentCard.agent === actor && windowAgentCard.anchor() === anchor()) {
    windowAgentCard.close(true);
    return;
  }
  const valid = () => topic?.id === topicId && access === listAccessEpoch && !topicAgents && !retired && !topicUnavailable &&
    !shell.peopleFenced && !api.signedOut && !authorityReviewPending() && agentHasWindowCard(actor);
  if (!valid() || !anchor()?.getClientRects().length) return;
  closeWindowAgentCard();
  windowAgentCard = new WindowAgentCard({
    anchor, agent: actor, name: displayActor(actor), color: colorShown(actor), valid, shell, live,
    read: async (foreground, signal) => {
      const answer = checkedView(await api.view('workspace_team', { workspace_id: workspace, topic_id: topicId, card_locations: true },
        { readClass: foreground ? 'foreground' : 'background', signal }), bootstrap.instance_id);
      if (answer.workspace_id !== workspace || answer.topic_id !== topicId || !Array.isArray(answer.items))
        throw Error('The agent card could not be confirmed.');
      return answer;
    },
    readSingle: (name, args, options) => readTopicAgentCard(name,
      { workspace_id: workspace, actor_ids: [actor], allow_missing: true, ...args }, options),
    waiting: topicAgentWaiting, waitingAt: topicAgentWaitingAt,
    onClose: () => { windowAgentCard = null; },
    topicAgents: {
      reader: bootstrap.actor, topicId, nameOf: displayActor, accept: acceptCoverPayload,
      reply: (id, control, host) => run(async () => {
        if (control.isConnected && coverWritingAvailable(topicId)) await cardReplies.open(id, host, { inlineHost: true });
      }),
      openWaiting: (id, { dossier = true, question = false } = {}) => {
        closeWindowAgentCard();
        run(() => landOnMessage(id, { dossier, question, exact: true, highlight: true }));
      },
      openAgent: (row, { waiting, opener, focusComposer }) => run(() => showTopicAgents({ member: row.actor_id,
        sourceName: displayActor(row.actor_id), waiting, opener, focusComposer })),
    },
  });
  windowAgentCard.paint();
}

function reloadAgents(place, options) {
  if (retired || shell.peopleFenced || api.signedOut) return;
  const address = window.location.href;
  const target = new URL(address);
  // Only the navigation from this button carries the saved choice. A toolbar
  // refresh after choosing Stay still loads the unmarked address.
  target.searchParams.set(agentsReloadKey, crypto.randomUUID());
  try {
    window.sessionStorage.setItem(agentsReloadKey, JSON.stringify({
      address, destination: target.href, state: window.history.state,
      place, options, actor: bootstrap.actor, instance: bootstrap.instance_id, build: shell.build,
    }));
  } catch {
    shell.leave();
    return;
  }
  shell.leave(target.href, { replace: true });
}

function readAgentsReload() {
  if (!window.location?.search?.includes(agentsReloadKey + '=')) return null;
  const address = new URL(window.location.href);
  const destination = address.href;
  address.searchParams.delete(agentsReloadKey);
  let saved = null;
  try {
    const record = JSON.parse(window.sessionStorage.getItem(agentsReloadKey));
    if (record?.destination === destination && new URL(record.address).origin === address.origin) {
      window.sessionStorage.removeItem(agentsReloadKey);
      saved = record;
    }
  } catch { /* An unrecognized reload address can still open the page. */ }
  // Restore the clean address and its rail history position before the shell
  // starts, including when the requested view can no longer be reopened.
  window.history.replaceState(saved?.state ?? window.history.state, '', saved?.address ?? address.href);
  return saved;
}

function takeAgentsReload(place) {
  const saved = agentsReloadArrival;
  agentsReloadArrival = null;
  return saved?.place === place && saved.actor === bootstrap.actor && saved.instance === bootstrap.instance_id && saved.build !== shell.build
    ? saved.options : null;
}

function restoreTopicAgents(arrival, stillArriving) {
  const options = takeAgentsReload(topic.id) ?? arrival;
  if (options && stillArriving() && !shell.queuedBeforeReady)
    return run(() => showTopicAgents({ ...options, opener: $('topic-team-link') }));
}

function emptyTopicForFirstMessage() {
  return topic?.kind === 'topic' && !topic.archived && topicHasNoDossiers(views);
}

async function showTopicAgents({ member = null, gridMember = null, opener = null, setup = false, sourceName = null, outside = false,
  creation = false, returnToAgents = false, returnToTeam = false, waiting = null, focusComposer = false } = {}) {
  if (!topic || retired || topicUnavailable || authorityReviewPending()) return;
  if (closeTopicKnowledge() === false) return false;
  if (topicAgents) {
    if (outside && !topicAgents.day && !topicAgents.directMember) {
      const showing = topicAgents;
      if (!showing.page?.answer) await showing.loading;
      const roster = showing.page?.topicRoster;
      if (roster?.page.current()) {
        const opening = roster.showOther(true);
        roster.focus();
        await opening;
      }
      return;
    }
    if (!gridMember) {
      if (member) {
        const showing = topicAgents;
        const request = showing.memberRequest = Symbol();
        const current = () => topicAgents === showing && showing.memberRequest === request;
        const memberRow = () => showing.page?.answer?.items.find(item => item.actor_id === member && item.kind !== 'person');
        if (!showing.page?.answer) await showing.loading;
        if (!current()) return;
        let row = memberRow();
        if (!row && returnToAgents && showing.refresh) {
          // A new pill can arrive before the Team read includes its agent.
          await showing.refresh.afterAction();
          if (!current()) return;
          row = memberRow();
        }
        if (row) await showing.openAgent(row, { setup, focusComposer, opener: returnToAgents ? opener : null });
        else if (returnToAgents && showing.focusGridMember) {
          showing.gridMember = member;
          showing.focusGridMember();
        } else showing.page?.focusAgent(member, setup, sourceName);
      }
      return;
    }
    if (!topicAgents.day && !topicAgents.directMember) {
      topicAgents.memberRequest = null;
      topicAgents.action = null;
      Object.assign(topicAgents, { gridMember, opener });
      topicAgents.focusGridMember?.();
      return;
    }
    if (!closeTopicAgents(true, { switchingTabs: true })) return;
  }
  closeWindowAgentCard();
  const host = $('team-page'), toggle = $('topic-team-link');
  const sourceTopic = topic.id;
  const showing = topicAgents = { host, opener, returnToTeam, gridMember, directMember: member, scroll: window.scrollY };
  const undoCurrent = () => topic?.id === sourceTopic && !retired && !topicUnavailable &&
    !shell.peopleFenced && !api.signedOut && !authorityReviewPending();
  const current = () => topicAgents === showing && undoCurrent();
  host.classList.add('topic-agents-page');
  host.hidden = false;
  toggle.setAttribute('aria-expanded', 'true');
  document.body.dataset.topicAgents = '';
  syncForYouDossier();
  desktopTopicBar?.setAgents(true);
  refreshTopicPillActions();
  window.scrollTo({ top: 0, behavior: 'instant' });
  paintNewAbove();
  paintNewBelow();
  const options = { member, setup, sourceName, outside, creation, returnToAgents, returnToTeam, waiting, focusComposer };
  showing.loading = loadTopicAgents(showing, options, current, undoCurrent);
  return showing.loading;
}

async function loadTopicAgents(showing, options, current, undoCurrent) {
  if (!current()) return;
  let openingTiming = beginTiming('agents_open');
  const { host } = showing, topicId = topic.id, workspace = topic.workspace_id;
  const { member, setup, sourceName, outside, creation, returnToAgents, returnToTeam, waiting, focusComposer } = options;
  const reopenTeam = () => openDestination({ kind: 'team', id: workspace, member }, 'Team');
  const agentTab = () => desktopTopicBar?.visible ? $('topic-team-link') : null;
  const openingNote = node('p', 'Opening Agents…', 'team-note');
  openingNote.setAttribute('role', 'status');
  host.replaceChildren(openingNote);
  const openingFocus = document.activeElement;
  let CardViews, openSetup;
  const moduleLoaded = timingCall(openingTiming, 'span', 'module_load');
  try { ({ TeamCardViews: CardViews, openInlineAgentSetup: openSetup } = await loadTeamCardViews(shell, current)); }
  catch (error) {
    finishUnpainted(openingTiming, 'agents_grid_dom');
    if (current()) {
      const notice = node('div');
      host.replaceChildren(notice);
      showTeamLoadFailure(notice, {
        updated: error.updated, words: 'Agents could not open.',
        back: returnToTeam ? reopenTeam : () => closeTopicAgents(),
        backLabel: returnToTeam ? '‹ Team' : '‹ Feed', feedBack: !returnToTeam,
        retry: () => run(() => loadTopicAgents(showing, options, current, undoCurrent)),
        reload: () => reloadAgents(topic.id, { ...options, gridMember: showing.gridMember }),
      });
    }
    return;
  } finally { timingCall(moduleLoaded, 'call'); }
  if (!current()) { finishUnpainted(openingTiming, 'agents_grid_dom'); return; }
  const list = node('div', undefined, 'topic-agents-list');
  host.replaceChildren(list);
  const cardOptions = {
    workspace, reader: bootstrap.actor,
    openPdf: (attachment, source) => api.openPdfPreview(bootstrap.instance_id, attachment, source, document),
    readImage: async (attachment, source) => (await api.media(bootstrap.instance_id, attachment, source)).blob,
    read: readTopicAgentCard,
  };
  const cards = showing.cards = new CardViews({
    host: list, ...cardOptions, messageActions: agentCardMessageActions(workspace, current, topicId), wheelhouse: true,
  });
  const startAction = () => {
    showing.memberRequest = null;
    showing.dayFailure?.remove();
    showing.dayFailure = null;
    const action = showing.action = Symbol();
    return () => current() && showing.action === action;
  };
  const page = showing.page = new TeamPage({ bootstrap, personChoice, host: list, workspace, member, cards, current, undoCurrent, color: colorShown, agentColors: colors,
    changeAgentTopic: async (actor, entry, present, removed) => {
      const panel = entry.topic_id === topicId ? participantsPanel : null;
      const existing = panel?.presentPeople().find(person => person.actor_id === actor);
      const person = present ? removed?.person : existing;
      let receipt;
      if (page.topicRoster && panel && person && Boolean(existing) !== present) {
        let error;
        const changed = await page.topicAgents.roster.change(person, present, {
          undo: false, refused: refusal => { error = refusal; },
        });
        receipt = changed ? { status: 'committed', person } : { error: error ?? { message: 'The topic could not be updated.' } };
      } else receipt = await setAgentTopicPresence(actor, entry, present);
      if (receipt?.status === 'committed' && current() && showing.day?.actor === actor) {
        if (present) showing.day.restoreJoinedTopic(removed?.joinedTopic);
        else receipt = { ...receipt, joinedTopic: showing.day.removeJoinedTopic(entry.topic_id) };
        void showing.refresh.afterAction().catch(failed);
      }
      return receipt;
    },
    createAgent: { api, bootstrap },
    shell, reloadAfterUpdate: () => reloadAgents(topic.id, { outside: page.outside, creation: true }),
    read: (name, args, timing) => pipelineView(name, args, undefined, timing),
    reload: () => showing.refresh.afterAction(), send: pipelineSend,
    add: (actor_id, workspace_revision, operation) => pipelineSend('workspace.member_set', { workspace_id: workspace },
      { actor_id, present: true }, { workspace_revision }, operation),
    topicAgents: { topicId: topic.id, setup, sourceName, outside, startCreation: startAction,
      roster: topic.kind === 'conversation' ? null : {
        instanceId: bootstrap.instance_id,
        empty: () => topicHasNoDossiers(views),
        pencilOpener: () => inline?.popReturnFocus,
        firstMessage: !returnToTeam && topic.kind === 'topic' ? {
          empty: emptyTopicForFirstMessage,
          title: () => topic.title,
          available: () => current() && !showing.day && !showing.directMember && emptyTopicForFirstMessage() && inline.admits(),
          open: (button, people) => inline.popFirstMessage(people, button, (message, writingCurrent) => {
            if (!current() || showing.day || !closeTopicAgents(false)) return;
            return jumpOpenDossier(message, () => undoCurrent() && !topicAgents && writingCurrent());
          }),
        } : null,
        reader: bootstrap.actor,
        state: () => ({
          people: participantsPanel?.presentPeople() ?? [],
          busy: participantsPanel?.busy,
          mayAdd: participantsPanel?.mayAdd,
          manage: participantsPanel?.manage,
          error: participantsPanel?.error,
        }),
        directory: () => directoryPeople,
        readDirectory: () => refreshDirectory(true),
        color: participantPill,
        openPeople: () => {
          if (current() && participantsPanel?.mayAdd) participantsPanel.toggle(true);
        },
        personMenu: (person, label, onTeam, anchor) => {
          if (current()) return openTopicPillMenu(anchor, { person, label, onTeam, visiting: false }, agentTab());
        },
        address: (person, button) => {
          if (!current() || showing.day || !inline?.admits() || inline.editor.context.topicId !== topicId) return;
          if (person.kind !== 'agent') {
            if (closeTopicAgents(false)) inline.popAddressed(person.actor_id, 'tell', agentTab(), { explicit: true });
            return;
          }
          const access = listAccessEpoch;
          inline.popAgentCardAsk(person.actor_id, button, (id, writingCurrent) => {
            if (current() && !showing.day)
              return openKnowledgePost(id, () => undoCurrent() && access === listAccessEpoch && writingCurrent());
          });
        },
        change: (person, present, options) => current() && participantsPanel?.changeTopic(person, present, options),
        openWait: wait => {
          const message = wait?.first_message_id;
          const target = message ?? wait?.first;
          if (!target || !closeTopicAgents(false)) return;
          run(() => landOnMessage(target, { question: Boolean(message), dossier: !message, exact: true }));
        },
      },
      back: returnToTeam ? () => run(reopenTeam) : () => closeTopicAgents(),
      backLabel: returnToTeam ? '‹ Team' : '‹ Feed', feedBack: !returnToTeam,
      backFocus: returnToTeam ? null : agentTab,
      missingAgent: returnToTeam ? () => {
        const fallback = node('div');
        const notice = node('p', 'This agent is unavailable.', 'team-note');
        notice.setAttribute('role', 'status');
        fallback.append(page.back, notice);
        list.hidden = true;
        list.before(fallback);
        page.back.focus();
      } : null,
      color: (id, anchor) => run(() => pickColor(id, anchor)),
      waiting: topicAgentWaiting, waitingAt: topicAgentWaitingAt,
      accept: acceptCoverPayload,
      reply: (id, anchor, host) => run(async () => {
        if (!anchor.isConnected || !coverWritingAvailable(page.topicAgents.topicId)) return;
        await cardReplies.open(id, host, { inlineHost: true });
      }),
      nameOf: displayActor,
      reportRetirementReadFailure: () => showing.day?.inlineSetup?.reportRetirementReadFailure(),
      openWaiting: (id, { dossier = true, question = false } = {}) => {
        if (!closeTopicAgents(false)) return;
        run(() => landOnMessage(id, { dossier, question, exact: true, highlight: true }));
      },
      openAgent: (row, dayOptions) => {
        if (row.actor_id === member && !dayOptions.opener) {
          dayOptions = { ...dayOptions, waiting, focusComposer };
          if (returnToAgents) {
            const card = [...page.grid.children].find(child => child.dataset.teamActor === member);
            dayOptions.opener = card?.querySelector('.pill-name') ?? page.backTarget();
          }
        }
        return run(() => showing.openAgent(row, dayOptions));
      },
    },
  });
  // The shared Team dialog remains available when the gallery is hidden.
  host.append(page.sheet);
  showing.openAgent = async (row, { setup: editing = false, waiting = null, opener: fromList = null,
    focusComposer: focusWriting = false } = {}) => {
    const mayLeave = () => showing.day?.inlineSetup?.prepareToLeave() !== false && cards.prepareToLeave();
    if (!mayLeave()) return;
    const requested = startAction();
    page.clearCreationFailure();
    let TeamAgentDay;
    try { ({ TeamAgentDay } = await loadTeamAgentDay(shell, requested)); }
    catch (error) {
      if (requested()) {
        const notice = showing.dayFailure = node('div');
        list.before(notice);
        showTeamLoadFailure(notice, {
          updated: error.updated, words: 'The agent’s day could not open.',
          back: returnToTeam ? reopenTeam : () => closeTopicAgents(),
          backLabel: returnToTeam ? '‹ Team' : '‹ Feed', feedBack: !returnToTeam,
          retry: () => run(() => showing.openAgent(row, { setup: editing, waiting, opener: fromList, focusComposer: focusWriting })),
          reload: () => reloadAgents(topic.id, { member: row.actor_id, setup: editing, outside: page.outside,
            returnToAgents: Boolean(fromList), returnToTeam, waiting, focusComposer: focusWriting }),
        });
      }
      return;
    }
    if (!requested() || !mayLeave()) return;
    showing.day?.dispose();
    page.closeSheet();
    page.management?.pinUndoBefore(list);
    list.hidden = true;
    document.body.dataset.agentDay = '';
    const dayCards = new CardViews({ host, ...cardOptions });
    const id = row.actor_id;
    const still = () => current() && showing.day === day;
    const goBack = () => {
      if (returnToTeam && !fromList) {
        if (mayLeave()) return run(reopenTeam);
        return;
      }
      if (!fromList) return closeTopicAgents();
      if (day.inlineSetup?.prepareToLeave() === false) return;
      day.dispose();
      showing.day = null;
      list.hidden = false;
      delete document.body.dataset.agentDay;
      page.topicRoster?.paintFirst();
      const focus = fromList.isConnected && fromList.getClientRects().length ? fromList : page.backTarget();
      focus.focus({ preventScroll: true });
    };
    const openDayDossier = (targetTopic, message, anchor, land = 'dossier') => run(() => {
      if (targetTopic !== topic.id) {
        if (!mayLeave()) return;
        page.management?.pinUndoBefore(list);
        return openDestination({ ...topicTarget(targetTopic, message), land }, anchor.textContent, anchor);
      }
      if (!closeTopicAgents(false)) return;
      return landOnMessage(message, { dossier: land === 'dossier', question: land === 'question', exact: true, highlight: true });
    });
    // An outcome wait can be on a different topic or beyond the first page.
    const exactWait = returnToTeam || page.workspaceWaits;
    const day = showing.day = new TeamAgentDay({
      host, actor: id, viewer: bootstrap.actor, current: still, nameOf: displayActor, colorOf: colorShown,
      back: goBack, backLabel: fromList ? '‹ Agents' : returnToTeam ? '‹ Team' : '‹ Feed',
      feedBack: !fromList && !returnToTeam, backFocus: !fromList && !returnToTeam ? agentTab : null,
      onFirstRead: waiting ? () => {
        const card = day.landWaiting(waiting, { exact: exactWait });
        if (card) lightWaitingCard(card);
      } : null,
      read: async (section, cursor) => {
        const answer = checkedView(await api.view('workspace_team_agent_dossiers', {
          workspace_id: workspace, topic_id: topic.id, actor_id: id, wait_cards: true, ...(section && { section, cursor }),
          ...(exactWait && waiting && { focus_wait: waiting }),
        }, { readClass: 'foreground', whileBusy: still }), bootstrap.instance_id);
        if (answer.workspace_id !== workspace || answer.topic_id !== topic.id || answer.actor_id !== id)
          throw Error('The agent’s dossiers could not be confirmed.');
        return answer;
      },
      navigate: openDayDossier,
      openWindow: (targetTopic, rootId, opener) => still() &&
        messageWindows?.openRemote(targetTopic, rootId, { opener }),
      inside: {
        read: async (opening, cursor, current) => {
          const page = checkedView(await api.view('topic_messages', {
            topic_id: opening.topic_id, dossier_id: opening.root_id, read_marks: true, limit: 12,
            ...(cursor != null && { cursor }),
          }, { readClass: 'foreground', whileBusy: current }), bootstrap.instance_id);
          if (!page.items.every(item => item.topic_id === opening.topic_id && item.stack_position?.root_id === opening.root_id))
            throw Error('The replies could not be confirmed in this dossier.');
          if (current()) for (const item of page.items) rememberActorHistory(historicalActors, item);
          return page;
        },
        displayRules,
        marked: item => (Math.max(marks?.state(item.id)?.mark_revision ?? 0, item.mark_revision ?? 0) % 2) === 1,
        onScreen,
        canRead: () => still() && Boolean(day.row) && !readingStopped && !registry.disposed && !registry.current &&
          !reader.dialog.open && !review.open && !$('for-you-sheet')?.open && !authorityReviewPending() &&
          !shell.peopleFenced && !retired && !topicUnavailable &&
          document.visibilityState === 'visible' && document.hasFocus() && !document.querySelector('dialog:modal'),
        seen: item => readThrough.seenMessage(item.topic_id, { id: item.id, seq: item.seq, revision: revisionOf(item) }),
        paintThumb: (host, item) => paintReactions(host, item, bootstrap.actor, bootstrap.actor_kind, document,
          reactions?.pending.get(item.id) ?? null, { currentOnly: true, nameOf: displayActor }),
        thumb: (item, current, paint) => run(async () => {
          if (!current() || authorityReviewPending() || shell.peopleFenced || reactions.busy.has(item.id)) return;
          try {
            const close = !thumbed(item, bootstrap.actor) && cardReplies.captureEmpty(item.id);
            const pending = thumbMessage(item, !thumbed(item, bootstrap.actor));
            paint();
            const receipt = await pending;
            if (receipt?.status === 'committed' && current()) {
              if (receipt.result?.thumbed && close) close();
              await showing.refresh?.afterAction();
            }
          } finally { if (current()) paint(); }
        }),
        reply: (item, card, opener, current) => run(() => {
          if (!current() || authorityReviewPending() || shell.peopleFenced || outcomeReached) return;
          return openScopedCardReply(item.id, item.topic_id, workspace, card, opener, current);
        }),
        edit: (card, event) => {
          const surface = day.openingReplySurface(card);
          if (!surface?.current() || !mayEdit(surface.item, editRights())) return;
          if (event.type === 'click' && (event.defaultPrevented || !plainPointerClick(event) ||
              editPointer?.type !== 'touch' || editPointer.dragged || !cardEditWords(event.target))) return;
          run(() => editMessageInCard(surface.item.id, null, surface));
        },
        retire: (id, card) => {
          if (messageEdit?.surface?.card === card) leaveEdit(messageEdit, { closing: true });
          if (cardReplies.rows.get(id)?.card === card) cardReplies.retire(id);
        },
      },
      composer: {
        mount: (slot, name) => inline.showAgentDay(slot, {
          id, name, current: () => still() && Boolean(day.row?.enabled), leave: () => closeTopicAgents(false),
          hold: paint => day.current() ? day.holdOpeningPlace(paint) : paint(),
          openSent: openDayDossier, receive: (topic, receipt, body) => day.sent(topic, receipt, body),
        }),
        unmount: slot => inline.hideAgentDay(slot),
        open: () => { if (still() && closeTopicAgents(false)) inline.pop(); },
      },
      reply: (targetTopic, message, anchor) => run(() => replyMessage(message, anchor, null, targetTopic)),
      cover: {
        accept: async (message, targetTopic, button) => {
          const accepted = await acceptCoverPayload(message, targetTopic, button, {
            topicId, workspaceId: workspace, current: still,
          });
          if (accepted && still()) void showing.refresh?.refresh().catch(() => {});
        },
        title: item => attachmentTitle(item) || item.title || coverLead(document, coverOf(item) ?? {}) || 'Untitled dossier',
        replyTarget: item => item.reply_to ?? item.root_id,
        draw: (item, previous) => {
          const cover = coverOf(item);
          return cover ? coverSheet(document, cover, {
            viewer: bootstrap.actor, nameOf: displayActor, topicId: item.topic_id, rootId: item.root_id,
            dossierName: attachmentTitle(item) || item.title,
            readOnly: item.topic_id !== topic.id, current: still,
          }, previous) : null;
        },
      },
      side: {
        mount: (column, item) => dayCards.mountDaySide(page, column, item),
        dispose: () => dayCards.dispose(),
        canSetup: item => item.kind === 'mac' || item.kind === 'hosted',
        setup: (item, setupHost, close) => openSetup(setupHost, page, item, {
          close: () => { page.management?.pinUndoBefore(list); close(); },
          allowColor: id !== bootstrap.actor, showName: false,
          retainRetirement: retained => { day.retirementPending = retained; },
        }),
        openQueue: (item, kind, control) => {
          page.buttons.get(id)?.set(kind, control);
          page.openList(item, kind, kind);
        },
      },
    });
    if (editing && !day.gear.hidden) {
      day.paintIdentity(row);
      if (!day.gear.hidden) day.setup(true);
    }
    const loading = day.load(row);
    if (focusWriting) inline.focusAgentDay(day.composerHost);
    await loading;
  };
  showing.focusGridMember = () => {
    if (!current() || !page.answer || !showing.gridMember) return;
    const member = showing.gridMember;
    showing.gridMember = null;
    if (!page.focusAgent(member) && !page.topicRoster?.focusChoice(member))
      page.backTarget().focus({ preventScroll: true });
  };
  showing.refresh = followTeamCommits({ load: async () => {
    const timing = openingTiming;
    openingTiming = null;
    const loaded = await page.load(timing);
    if (loaded) {
      showing.directMember = null;
      refreshTopicPillActions();
      page.topicRoster?.paintFirst();
      if (document.activeElement === page.backTarget()) showing.focusGridMember();
      else showing.gridMember = null;
    }
    if (current() && showing.day && (loaded || !page.answer)) await showing.day.load(page.answer?.items.find(row =>
      row.actor_id === showing.day.actor && !row.retired && row.seat_state !== 'ended'), loaded);
    return loaded;
  }, live, onError: failed });
  if (document.activeElement === openingFocus && !openingFocus?.matches?.('input,textarea')) {
    page.backTarget().focus({ preventScroll: true });
  }
  await showing.refresh.refresh();
  finishUnpainted(openingTiming, 'agents_grid_dom');
  openingTiming = null;
  if (outside && current() && page.answer) {
    if (document.activeElement === page.backTarget()) (page.topicRoster ?? page.additions).focus();
    void page.topicRoster?.showOther(true);
  }
  if (creation && current()) await page.openCreation();
}
async function scopedReplyRecipients(opened, read, owns) {
  const destination = opened.topic;
  const readTeam = () => readMembers({ view: read }, bootstrap.instance_id, destination.workspace_id).catch(error => {
    if (readFailure(error).kind === 'forbidden') return [];
    throw error;
  });
  let members = !destination.dossier_wake && destination.workspace_id === topic?.workspace_id && outcomeMembers
    ? outcomeMembers : await readTeam();
  let wakeTeam = destination.dossier_wake_team;
  let rosterRevision = wakeRosterRevision(destination, opened.participants);
  let projection, participants, roster, offered, wakeEnabled = destination.dossier_wake === true, revision = destination.version;
  const project = records => {
    projection = records;
    participants = records.filter(person => person.actor_id !== bootstrap.actor && person.enabled &&
      (person.outside !== true || person.receiving !== false));
    roster = new Map(members.filter(person => person.actor_id !== bootstrap.actor)
      .map(person => [person.actor_id, person]));
    // A topic participant can lack the registered name supplied by the team.
    for (const person of participants) {
      const member = roster.get(person.actor_id);
      roster.set(person.actor_id, !person.name && member?.name
        ? { ...person, name: member.name, name_truncated: member.name_truncated } : person);
    }
    offered = [...roster.values()].filter(person => person.enabled && !person.seat_ended &&
      (person.outside !== true || person.receiving !== false))
      .map(person => ({ ...person, ...mentionIdentity(person, () => personChoice(person, [...roster.values()])) }));
  };
  project(opened.participants);
  return {
    dossierWakeScope: id => ({ enabled: id === destination.id && wakeEnabled, revision, rosterRevision,
      read: async args => checkedView(await read('dossier_wake_audience', args, { readClass: 'foreground' }), bootstrap.instance_id) }),
    addressable: () => participants.map(person => person.actor_id),
    actorLabel: id => roster.get(id)?.name || actorLabel(id),
    outsidePerson: id => outsidePerson(id, projection),
    outsideAudience: id => id === destination.id ? outsideAudience(projection) : [],
    seatEnded: id => roster.get(id)?.seat_ended === true,
    people: () => ({ everyone: participants.map(person => person.actor_id), members: () => offered,
      kindOf: id => id === bootstrap.actor ? undefined : roster.get(id)?.kind }),
    reach: id => projection.some(person => person.actor_id === id && person.outside === true && person.receiving === false)
      ? { reachable: false, disabled: true } : roster.has(id) ? { reachable: roster.get(id).enabled === true } : null,
    followRecipients: ui => {
      const current = () => owns() && !ui.disposed;
      const refresh = reloader(async () => {
        if (!current()) return;
        const next = checkedView(await read('topic', { topic_id: destination.id }, { readClass: 'background' }), bootstrap.instance_id);
        if (!current() || next.topic.id !== destination.id || !Array.isArray(next.participants)) return;
        // A scoped reply does not watch its destination's workspace.
        // Without a wake revision, a team-only change leaves the topic unchanged.
        if (next.topic.dossier_wake_team == null || next.topic.dossier_wake_team !== wakeTeam) {
          const latestTeam = await readTeam();
          if (!current()) return;
          members = latestTeam;
        }
        wakeTeam = next.topic.dossier_wake_team;
        rosterRevision = wakeRosterRevision(next.topic, next.participants);
        project(next.participants);
        revision = next.topic.version;
        wakeEnabled = next.topic.dossier_wake === true;
        if (ui.editor && !ui.root.hidden) {
          ui.paintRecipients();
          ui.paintChoice();
          ui.input?.mentions?.refresh();
        }
      });
      const stop = live?.listen(event => {
        if (!current()) stop?.();
        else if (refreshesContent(event)) void refresh().catch(() => {});
      });
      // Close the gap between reading the destination and mounting its composer.
      void refresh().catch(() => {});
      return stop;
    },
  };
}

async function openScopedCardReply(id, topicId, workspaceId, host, opener, current, canOpen = () => true) {
  const owns = () => current() && host.isConnected;
  const read = async (name, args, { readClass = 'foreground' } = {}) => checkedView(await api.view(name, args, {
    readClass, whileBusy: owns,
  }), bootstrap.instance_id);
  const elsewhere = topicId !== topic?.id;
  const opened = elsewhere ? await read('topic', { topic_id: topicId }) : null;
  const destination = elsewhere ? opened.topic : topic;
  if (!owns() || !canOpen()) return false;
  if (destination?.id !== topicId || destination.workspace_id !== workspaceId ||
      destination.archived || destination.replaced_by) throw Error('The reply topic is no longer available.');
  const recipientScope = elsewhere ? await scopedReplyRecipients(opened, read, owns) : null;
  if (!owns() || !canOpen()) return false;
  return Boolean(await cardReplies.open(id, host, { inlineHost: true, destination, recipientScope, opener, canOpen }));
}

function imageWindowsCurrent() {
  return !retired && !shell.peopleFenced && !api.signedOut && !topicUnavailable &&
    (!registry || !registry.disposed && !authorityReviewPending());
}

function forYouViewport() {
  return bootstrap.actor_kind === 'human'
    ? window.matchMedia?.(topic ? '(max-width: 760px), (pointer: coarse), (pointer: fine)'
      : '(min-width: 761px) and (pointer: fine)') : null;
}

function watchForYouViewport() {
  const media = forYouViewport();
  if (!media) return null;
  const activate = () => { if (!retired && media.matches) void run(openForYouWindow); };
  media.addEventListener?.('change', activate);
  stopForYouActivation = () => media.removeEventListener?.('change', activate);
  return media;
}

function fenceForYou() {
  forYouWindow?.fence();
  const chip = $('phone-for-you');
  if (chip) chip.hidden = true;
}

function phoneSheetAvailable(allowLoading = false) {
  const panel = forYouWindow;
  return panel?.available() && (allowLoading || panel.loadedWorkspace !== undefined) && !panel.fenced && !panel.readFailed &&
    typeof window.HTMLDialogElement?.prototype.showModal === 'function';
}

function paintPhoneForYou() {
  if (personPage) return;
  const chip = $('phone-for-you');
  if (!imageWindowsCurrent() || bootstrap.actor_kind !== 'human' || !chip?.onclick) return;
  const count = phoneTopicWaits;
  const sheetAvailable = phoneSheetAvailable(Boolean(topicAnswerCount));
  const checking = sheetAvailable && (forYouWindow.hasChecking || forYouWindow.hasExtras);
  const deadlines = sheetAvailable && forYouWindow.hasDeadlines;
  chip.hidden = count === 0 && !checking && !deadlines && !topicAnswerCount;
  if (sheetAvailable) {
    if (!chip.hasAttribute('aria-haspopup')) {
      chip.setAttribute('aria-haspopup', 'dialog');
      chip.setAttribute('aria-expanded', 'false');
    }
    if (forYouWindow.sheet?.isConnected && !chip.hasAttribute('aria-controls'))
      chip.setAttribute('aria-controls', forYouWindow.sheet.id);
  } else if (chip.getAttribute('aria-expanded') !== 'true') {
    for (const attribute of ['aria-haspopup', 'aria-controls', 'aria-expanded']) chip.removeAttribute(attribute);
  }
  const tally = chip.querySelector('.for-you-chip-count');
  const number = count ? String(count) : '';
  const snoozedOnly = !count && !topicAnswerCount && !deadlines && sheetAvailable && forYouWindow.hasExtras && !forYouWindow.hasChecking;
  const answerWords = snoozedOnly ? 'For you' : answerCountWords(topicAnswerCount, count);
  const name = topicAnswerCount ? (count ? `${count} for you${answerWords}` : answerWords)
    : count ? `For you · ${count}` : 'For you';
  chip.toggleAttribute('data-answer-only', snoozedOnly || (!count && topicAnswerCount > 0));
  const answerTally = chip.querySelector('.for-you-answer-count');
  if (answerTally.textContent !== answerWords) answerTally.textContent = answerWords;
  if (tally.textContent !== number) tally.textContent = number;
  if (chip.getAttribute('aria-label') !== name) chip.setAttribute('aria-label', name);
  forYouWindow?.paintChipArrival(tally, count);
}

function openComingUp(opener, keyboard) {
  return run(async () => {
    // The outcome's phone layout has no automatic For you window.
    const panel = await openForYouWindow({ rail: true });
    if (opener.isConnected && !retired) panel?.openComingUp(opener, keyboard);
  });
}

async function openRailForYou(opener) {
  const opening = shell.drawer?.opening;
  if (!opening) return;
  const current = () => imageWindowsCurrent() && opener.isConnected && shell.drawer?.opening === opening;
  if (!current()) return;
  if (freshness?.stopped) return shell.drawer.close();
  const panel = await openForYouWindow({ rail: true });
  // Retry updates can finish just before the window's recovery read runs.
  // Join that read instead of dropping the first tap back in the drawer.
  if (current() && panel?.phone.matches && panel.fenced) await panel.refreshNow({ openingRail: current });
  if (current() && freshness?.stopped) return shell.drawer.close();
  if (!current() || !panel?.phone.matches || panel.fenced) return;
  const top = $('rail').scrollTop;
  const resume = () => {
    if (!imageWindowsCurrent() || !opener.isConnected) return;
    shell.drawer.resume(opener, top);
    panes.outline?.forYou?.refresh();
  };
  shell.drawer.close();
  if (!panel.openRail(opener, resume)) return resume();
  panel.releaseRailStep = shell.railSheetHistory(() => panel.closeSheet(true).catch(status));
}

async function openPhoneForYou(opener) {
  const record = topic, landing = landingSerial;
  if (!record || (!phoneTopicWaits && !topicAnswerCount && !forYouWindow?.hasChecking && !forYouWindow?.hasExtras && !forYouWindow?.hasDeadlines)) return;
  const current = () => imageWindowsCurrent() && landingSerial === landing && topic?.id === record.id && opener.isConnected;
  if (!current()) return;
  const panel = forYouWindow ?? (topicAnswerCount ? await openForYouWindow() : null);
  if (!current()) return;
  if (phoneSheetAvailable(Boolean(topicAnswerCount))) {
    const opened = await run(() => {
      panel.setTopic(record.id, topicDisplayTitle(record), phoneTopicWaits, topicAnswerCount);
      return panel.openTopic(opener);
    });
    if (opened || !current()) return;
  }
  if (phoneTopicWaits) return desktopTopicBar.jumpToWait();
}

function syncForYouDossier(root = openDossiers?.current ?? null) {
  forYouWindow?.setCurrent(topicKnowledgeHost || topicAgents ? null : root);
}

async function openForYouWindow({ teamWorkspace = null, rail = false } = {}) {
  const pageCurrent = () => imageWindowsCurrent() && !freshness?.stopped && shell.page === thisRun;
  // A kept outcome has no local window, but the drawer still leads to waits elsewhere.
  const current = ({ railAction = false } = {}) => pageCurrent() &&
    (!outcomeReached || railAction || Boolean(forYouWindow?.resumeRail));
  const canStart = () => pageCurrent() && (rail || !outcomeReached);
  const team = teamWorkspace && shell.route()?.kind === 'team' && shell.route().id === teamWorkspace;
  if (bootstrap.actor_kind !== 'human' || !(team || rail || forYouViewport()?.matches) || !canStart()) return;
  if (forYouWindow) return forYouWindow;
  const { ForYouWindow } = await import('./for-you-window.mjs');
  if (!canStart()) return;
  if (forYouWindow) return forYouWindow;
  const layer = $('message-windows'), composer = $('new-message-sheet');
  const read = async (name, args, signal, foreground, owns) => checkedView(await api.view(name, args, {
    signal, readClass: foreground ? 'foreground' : 'background', whileBusy: owns,
  }), bootstrap.instance_id);
  const sourceOf = item => item.wait.ask_id ?? item.wait.message_id;
  const route = shell.route();
  const workspace = topic?.workspace_id ?? (team ? teamWorkspace : route?.kind === 'workspace' ? route.id : null);
  const followReply = async (target, title, opener) => {
    if (forYouWindow?.sheet?.open && !await forYouWindow.closeSheet()) return;
    if (pageCurrent() && !forYouWindow?.fenced) return openDestination(target, title, opener);
  };
  const openWait = (item, opener) => followReply({
    ...topicTarget(item.topic_id, sourceOf(item)), land: item.wait.ask_id ? 'question' : true,
  }, item.title, opener);
  const changeAskCheck = async (action, askId, operation, expected = {}) => {
    const receipt = await pipelineSend(`for_you.${action}`, { ask_id: askId }, {}, expected, operation);
    if (receipt?.status !== 'committed') {
      const error = Error(receipt?.error?.message ?? (action === 'check'
        ? 'The Ask could not be checked.' : 'The Ask could not be pulled back.'));
      error.recorded = receipt?.recorded === true;
      throw error;
    }
    return true;
  };
  const sendForYouThumb = async (id, revision, thumbRevision, thumbed) => {
    const expected = { thumb_revision: thumbRevision };
    if (thumbed) expected.message_revision = revision;
    // Reactions.committed updates the list on all three page types.
    const controller = reactions, panel = forYouWindow;
    const receipt = controller
      ? await controller.send('message.thumb', { id, revision }, { thumbed }, expected)
      : await pipelineSend('message.thumb', { message_id: id }, { thumbed }, expected);
    if (!current() || panel !== forYouWindow || receipt?.status !== 'committed' || !receipt.recorded ||
        receipt.kind !== 'message.thumb' || receipt.result?.message_id !== id) {
      throw Error(receipt?.error?.message ?? 'The thumbs-up could not be confirmed.');
    }
    if (!controller) panel.noteThumb(receipt.result, revision);
    if (topic) refreshDossierCounts();
    return receipt.result;
  };
  let readingFrame;
  forYouWindow = new ForYouWindow({
    layer, workspace, phoneChip: topic || team || route?.kind === 'workspace' ? $('phone-for-you') : null, phoneAvailabilityChanged: paintPhoneForYou,
    snoozedChanged: () => { if (topic && current()) paintHeader(topic); },
    upcoming: {
      binding: () => ({ instance_id: bootstrap.instance_id, authority: registry?.runtime.current ?? bootstrap.authority }),
      read: (name, args, owns, signal) => read(name, args, signal, name !== 'coming_up', owns),
      command: (request, settle) => api.command(request, {
        onChecked: receipt => { if (settle(receipt)) forYouWindow?.refresh(0); },
      }),
    },
    live, current, reader: bootstrap.actor,
    heightKey: 'theseus-for-you-height:' + JSON.stringify([bootstrap.instance_id, bootstrap.actor]),
    nameOf: displayActor, colorOf: colorShown, outsidePerson, notice: status,
    dismissed: forYouDismissals(), dismissedAnswers: dismissedForYouAnswers(),
    answerDismissed: () => { if (topic) refreshDossierCounts(); },
    openAnswer: async (item, opener) => {
      if (forYouWindow?.sheet?.open && !await forYouWindow.closeSheet()) return;
      if (forYouWindow?.frame && !forYouWindow.frame.panel.hidden && !await forYouWindow.close()) return;
      if (topic?.id !== item.topic_id) {
        return openDestination({ kind: 'topic', id: item.topic_id, message: item.message_id,
          act: 'discussion-answer', choice: item.kind + ':' + item.ref }, item.topic_title, opener);
      }
      // Saving a draft can remove the answer row that supplied the button.
      return openWikiDiscussion({ kind: item.kind, ref: item.ref, topicId: item.topic_id,
        label: item.label, messageId: item.message_id }, opener.isConnected ? opener : $('main'));
    },
    thumbAnswer: async item => {
      const source = await read('source', { source_ref: { kind: 'message', id: item.message_id } }, null, true, current);
      if (!current() || source.topic_id !== item.topic_id || source.withheld || source.removal || source.withdrawal ||
          revisionOf(source) !== item.revision) return false;
      await sendForYouThumb(item.message_id, item.revision, source.reactions?.thumb_revision ?? 0, true);
      return true;
    },
    thumbAsk: sendForYouThumb,
    replyToAnswer: async (item, host, opener) => {
      if (!topic) return followReply({ kind: 'topic', id: item.topic_id, message: item.message_id,
        land: true, act: 'ui', choice: 'reply' }, item.topic_title, opener);
      return openScopedCardReply(item.message_id, item.topic_id, item.workspace_id, host, opener, current);
    },
    keepAnswerReply: item => !cardReplies?.shown(item.message_id) || cardReplies.close(item.message_id, { focus: false }),
    dismissalChanged: item => {
      if (current() && item.topic_id === topic?.id) paintHeader(topic);
    },
    read: (args, signal, foreground, owns, onRetry) => displayRead(api, 'for_you', args,
      () => read('for_you', args, signal, foreground, owns), { signal, whileBusy: owns, onRetry }),
    readSource: (id, signal, owns, foreground = false) =>
      read('source', { source_ref: { kind: 'message', id } }, signal, foreground, owns),
    watchSourceChanges: (changed, filesChanged) => shell.follow({ messageEdited: changed, filesChanged }),
    paintAttachments: (strip, files, source, owns, line) => {
      paintSentAttachmentTiles(strip, files, { source: source.source_ref, topicId: source.topic_id, api,
        pictureAttachments: source.attachments ?? files,
        instanceId: bootstrap.instance_id, current: owns, notice: failure => showLine(line, failure || ''), later: true });
    },
    boundary: () => {
      const inline = $('inline-composer'), column = $('messages');
      const box = inline.getBoundingClientRect();
      // The pencil sheet is wider than the inline composer but leaves its column in place.
      const composerRight = (!composer.open && box.width ? box : column.getBoundingClientRect()).right;
      const composerTop = box.height && box.bottom > 0 && box.top < innerHeight ? Math.max(0, box.top) : null;
      return { composerRight, composerTop, composerBottom: box.bottom, observe: [inline, column], below: newArrivalDockBounds() };
    },
    navigate: (target, title, opener) => run(() => openDestination(target, title, opener)),
    accept: topic ? (item, button) =>
      acceptCoverPayload(sourceOf(item), item.topic_id, button, { topicId: topic.id, workspaceId: item.workspace_id, current }) : null,
    acknowledge: async ({ item, number, group }, operation) => {
      const target = { item, release: number };
      if (group !== undefined) target.group = group;
      const receipt = await pipelineSend('for_you.release_ack', target, {}, {}, operation);
      if (receipt?.status !== 'committed') throw Error(receipt?.error?.message ?? 'The release could not be acknowledged.');
      return true;
    },
    acknowledgeDeadline: async (noticeId, timeZone, operation) => {
      const receipt = await pipelineSend('for_you.wiki_deadline_ack', { notice_id: noticeId }, { time_zone: timeZone }, {}, operation);
      if (receipt?.status !== 'committed') throw Error(receipt?.error?.message ?? 'The comment deadline could not be acknowledged.');
    },
    checkAsk: (askId, operation) => changeAskCheck('check', askId, operation),
    uncheckAsk: (askId, questionId, operation) =>
      changeAskCheck('uncheck', askId, operation, { checking_question_id: questionId }),
    reply: async (item, host, opener, canOpen) => {
      if (!topic) return openWait(item, opener);
      const id = sourceOf(item);
      if (item.topic_id === topic.id && singleDossier?.enabled && singleDossier.root === id) {
        // The centered dossier already owns this draft. Bring its editor
        // back into view before focusing it through CardReplies.
        if (topicKnowledgeHost || topicAgents) desktopTopicBar?.feed();
        if (topicKnowledgeHost || topicAgents) return;
        if (forYouWindow.sheet?.open && !await forYouWindow.closeSheet()) return;
        if (!current() || !singleDossier?.enabled || singleDossier.root !== id) return;
        if (inline?.chooseKind('dossier-reply') === false) return;
        host = $('inline-center-dossier-reply');
        canOpen = undefined; // The center took over after closing the sheet.
      }
      return openScopedCardReply(id, item.topic_id, item.workspace_id, host, opener, current, canOpen);
    },
    keepReply: async item => !cardReplies?.shown(sourceOf(item)) || await cardReplies.close(sourceOf(item), { focus: false }),
    popOut: async (item, { point = null, rect = null, fromPanel = null, opener = null } = {}) => {
      if (!current()) return false;
      if (item.topic_id === topic?.id && !closeTopicAgents(false)) return false;
      const id = sourceOf(item);
      if (messageWindows && item.topic_id === topic?.id && messageWindows.current() && messageWindows.desktop.matches) {
        if (!messageWindows.isPoppedOut(id) && !messageWindows.canOpen()) return false;
        if (cardReplies.shown(id) && !await cardReplies.close(id, { focus: false })) return false;
        if (!current() || !messageWindows.current()) return false;
        if (!feedMessages().has(id)) {
          const loaded = await loadDossierMembers(item.root_id, null, id === item.root_id ? null : id,
            () => current() && messageWindows.current(), { background: false, pin: id });
          if (!loaded || !current() || !messageWindows.current()) return false;
        }
        const avoidComposer = () => {
          const cBox = composer.getBoundingClientRect();
          const sBox = $('inline-send').getBoundingClientRect();
          const composerTop = [cBox, sBox].filter(r => r.height && r.top > 0 && r.top < innerHeight)
            .reduce((edge, r) => Math.min(edge, r.top), Infinity);
          return Number.isFinite(composerTop)
            ? { left: cBox.width ? cBox.left : sBox.left, right: Math.max(cBox.right, sBox.right), top: composerTop, height: Math.max(cBox.height, sBox.height) }
            : null;
        };
        return Boolean(messageWindows.open(id, { rect, fromPanel, avoidComposer, point, focus: true, save: true }));
      }
      if (cardReplies?.shown(id) && !await cardReplies.close(id, { focus: false })) return false;
      if (!current()) return false;
      if (item.topic_id !== topic?.id &&
          messageWindows?.openRemote(item.topic_id, item.root_id, { point, rect, fromPanel, opener, sourceId: id })) return true;
      return openWait(item, opener);
    },
    isPoppedOut: item => Boolean(
      messageWindows && (item.topic_id === topic?.id ? messageWindows.isPoppedOut(sourceOf(item)) :
        messageWindows.windows.has(messageWindows.remoteKey(item.topic_id, item.root_id)))
    ),
    raisePoppedOut: item => current() && messageWindows?.current() &&
      (item.topic_id === topic?.id ? messageWindows.raise(sourceOf(item), true) :
        messageWindows.raiseRemote(item.topic_id, item.root_id)),
    isAnswered: (item, { ignoreThumb = false, listReadPending = false } = {}) => {
      if (item.topic_id !== topic?.id) return false;
      const id = sourceOf(item);
      if (questionStates?.closed.has(id) || questionStates?.removed.has(id)) return true;
      for (const session of registry?.sessions.values() ?? []) {
        for (const sub of session.editor.submissions ?? []) {
          if (sub.status !== 'confirmed' || sub.topicId !== topic.id || pendingSendReplyTo(sub) !== id ||
              (sub.sourceRef?.revision != null && sub.sourceRef.revision < item.wait.revision) ||
              questionStates?.removed.has(sub.receipt?.result?.message_id)) continue;
          const writing = sub.snapshot, sent = feedMessages().get(sub.receipt?.result?.message_id);
          if (writing?.part || (item.wait.ask_id && item.wait.go_ahead)) continue;
          // The server classifies a default reply. Keep the existing row hidden after Undo
          // until its canonical intent or a list read begun after Undo resolves the ambiguity.
          if (writing?.intent === 'reply_default' && !sent) {
            if (listReadPending) return true;
            continue;
          }
          const intent = sent ? sent.intent : writing?.intent;
          const recipients = sent?.addressees ?? writing?.addressees;
          if (item.wait.ask_id && intent === 'ask' && recipients?.includes(item.wait.author_id)) continue;
          if (sub.receipt?.result?.whisper && !recipients?.includes(item.wait.author_id)) continue;
          return true;
        }
      }
      const rootItem = feedMessages().get(item.root_id);
      const feedItem = feedMessages().get(id);
      for (const candidate of [coverOf(rootItem), feedItem && feedItem !== rootItem ? coverOf(feedItem) : null]) {
        if (!candidate) continue;
        if (item.wait.kind === 'preview' && candidate.payload?.done) return true;
        const answeredChoice = candidate.answered_choices?.find(row => row.ask_id === id && row.actor_id === bootstrap.actor);
        if (answeredChoice?.answer?.reply_id && !questionStates?.removed.has(answeredChoice.answer.reply_id) &&
            (answeredChoice.revision ?? item.wait.revision) >= item.wait.revision) return true;
        if (!ignoreThumb && Array.isArray(candidate.waiting) && (rootItem?.acts?.cover_revision ?? candidate.revision ?? 0) > item.cover_revision &&
            !candidate.waiting.some(w => !w.met && (w.ask_id ?? w.message_id) === id &&
              (w.actor_id ?? candidate.owner ?? bootstrap.actor) === bootstrap.actor)) return true;
      }
      if (!feedItem) return false;
      if (feedItem.removal || feedItem.withdrawal) return true;
      const question = questionOf(feedItem);
      if (terminalQuestion(question)) return true;
      const rev = revisionOf(feedItem);
      if (item.wait.ask_id) {
        if (item.wait.go_ahead && !item.wait.go_ahead_changed && rev === item.wait.revision &&
            answerOf(feedItem, bootstrap.actor) !== null) return true;
        if (question && Number.isSafeInteger(rev) && rev >= item.wait.revision) {
          // A cached empty waiting list can still reflect the thumb just undone.
          if (!ignoreThumb && Array.isArray(question.waiting_on) && !question.waiting_on.includes(bootstrap.actor)) return true;
          const choiceRow = question.choice_rows?.find(row => row.actor_id === bootstrap.actor);
          if (choiceRow?.answer?.reply_id && !questionStates?.removed.has(choiceRow.answer.reply_id) &&
              (choiceRow.revision ?? rev) >= item.wait.revision) return true;
        }
        return false;
      }
      return !ignoreThumb && (item.wait.kind === 'message' || item.wait.kind === 'preview') &&
        rev === item.wait.revision && thumbed(feedItem, bootstrap.actor);
    },
    changed: () => {
      if (!topic) return;
      if (messageWindows) messageWindows.scheduleReading();
      else if (!readingFrame) readingFrame = requestAnimationFrame(() => {
        readingFrame = null;
        if (current()) noteRead();
      });
    },
  });
  stopForYouActivation?.();
  stopForYouActivation = null;
  forYouWindow.setOutcomes(shell.outline?.forYouOutcomes ?? []);
  if (topic) forYouWindow.setTopic(topic.id, topicDisplayTitle(topic), phoneTopicWaits, topicAnswerCount);
  syncForYouDossier();
  if (!team) forYouWindow.refresh(0);
  window.addEventListener('pagehide', () => forYouWindow?.dispose(), { once: true });
  return forYouWindow;
}

function waitingAskMenu(topicId, id, wait) {
  const ownerForWait = () => wait?.actor_id === bootstrap.actor && wait.ask_id === id && snoozeOwner();
  const available = () => {
    if (topic?.id !== topicId || topic.archived || topic.replaced_by || outcomeReached || topicUnavailable) return false;
    if (topic.kind !== 'topic' && !(topic.kind === 'conversation' && ownerForWait())) return false;
    // A paged-out reply is still identified by its current-topic cover.
    const item = views?.messages.get(id);
    return !item || (item.topic_id === topicId && !item.removal && !item.withdrawal && !item.withheld && !item.acts?.trashed);
  };
  if (bootstrap.actor_kind !== 'human' || !available()) return null;
  // The cover may paint before Pins starts. Look up the current state on each
  // press, including for an Ask whose message is also the dossier root.
  return anchor => {
    const current = () => anchor.isConnected && available();
    if (!current()) return;
    const choice = topic.kind === 'topic' && topicPins?.topicId === topicId &&
      topicPins.directItems({ kind: 'message', id })[0];
    const items = [];
    const owner = ownerForWait();
    if (owner) {
      const timer = wait.snoozed?.find(entry => entry.actor_id === bootstrap.actor);
      items.push({ label: timer ? 'Wake now' : 'Snooze…', glyph: 'clock',
        act: () => current() && (timer ? wakeAsk(anchor.ownerDocument, owner, id, timer.until_ms)
          : openSnooze(anchor, id, owner, current)) });
    }
    if (choice) items.push({ ...choice, label: choice.glyph === 'pin' ? 'Pin' : 'Unpin',
      act: () => current() && choice.act() });
    if (items.length) openMessageMenu({ anchor, label: 'This question', sheet: true, fit: true, items });
  };
}

function wikiPagePinItems(id, workspaceId) {
  return topicPins?.wikiPageItems(id, workspaceId) ?? [];
}

function pagePinItems(id, scope, wikiPageId) {
  // Only the Notes editor carried out of a wiki has a parent page.
  // An independently opened Notebook item still pins its own revision stream.
  if (wikiPageId && scope?.kind === 'workspace') return wikiPagePinItems(wikiPageId, scope.id);
  return topicPins?.pageItems(id, scope, topic?.workspace_id) ?? [];
}

function picturePinItems(image) {
  return topicPins?.pictureItems(image) ?? [];
}

function captureImageStar(topicId) {
  return panes.outline?.imageStars.captureChange(topicId);
}

function imageWindowsForPage() {
  if (imageWindows) return imageWindows;
  const route = shell.route();
  const current = imageWindows = new ImageWindows({
    layer: $('message-windows'), scope: topic ? 'topic:' + topic.id : JSON.stringify([route.kind, route.id, route.member]),
    current: imageWindowsCurrent, nameOf: displayActor, notice: status, changed: () => messageWindows?.scheduleReading(),
    handles: { api, bootstrap, captureImageStar, picturePinItems, current: imageWindowsCurrent, view: pipelineView, inTurn: job => readInTurn(job, { first: true }) },
    openMessage: (destination, opener) => run(() => openDestination(destination, 'the image’s message', opener)),
  });
  const refresh = reloader(() => current.refresh());
  stopImageUpdates = live?.listen(event => {
    if (event.kind === 'refused') current.clear();
    else if (refreshesContent(event) && document.visibilityState === 'visible') void refresh();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refresh();
  }, { signal: current.listeners.signal });
  return current;
}

async function openImageWindow(ref, opener) {
  if (!imageWindowsCurrent()) return;
  const windows = imageWindowsForPage();
  if (!windows.desktop.matches) {
    const target = { kind: 'image', id: ref.attachment.id, message: ref.source_ref.id };
    const cancelRun = stashPictureRun(window, bootstrap, ref);
    const opened = await openDestination(target, 'the image', opener);
    if (opened === false) cancelRun();
    return opened;
  }
  const dialog = opener.closest('dialog[open]');
  let returnTo = opener;
  if (dialog && dialog === reader?.dialog) {
    await reader.close();
    if (dialog.open || !imageWindowsCurrent()) return;
    returnTo = document.activeElement;
  } else if (dialog?.classList.contains('agent-card-output-sheet')) {
    await new Promise(resolve => {
      dialog.addEventListener('close', resolve, { once: true });
      dialog.close();
    });
    returnTo = document.activeElement;
  }
  if (opener.closest('#things') && $('main').inert) {
    panes.things?.close(true);
    returnTo = document.activeElement;
  }
  windows.restore();
  windows.open(ref, returnTo);
}

// A copied image address rechecks its source before showing verified bytes.
async function initializeImagePage(route) {
  drawFeed(false, 'topic-pending', 'inline-composer', 'topic-navigation');
  document.querySelector('.rail').hidden = true;
  $('topic-title').textContent = 'Image'; $('topic-description').textContent = '';
  const host = $('image-page'); host.hidden = false;
  const ref = takePictureRun(window, bootstrap, route);
  const page = new ImagePage({ host, route, ref, title: $('topic-title'), byline: $('topic-description'),
    nameOf: displayActor, current: () => !retired, handles: { api, bootstrap, captureImageStar, current: imageWindowsCurrent,
    pagePin: bootstrap.actor_kind === 'human' ? (media, active) => picturePagePin(media, {
      view: pipelineView, send: (target, args) => pipelineSend('topic_pin.set', target, args),
    }, active) : null,
    view: (name, args) => pipelineView(name, args), inTurn: job => job() } });
  window.addEventListener('pagehide', () => page.dispose());
  await followCommits(() => page.load())();
  document.body.dataset.ready = 'true';
}
// A Notebook page as a deck of cards (docs/decks.md): no rail, so the deck has
// the width; "← Outcomes" and the logo block head it, and the eyebrow goes
// back to the page in its topic or outcome. The deck reads again on commits.
async function initializeDeckPage(route) {
  status('');
  drawFeed(false,'topic-pending','inline-composer');
  document.querySelector('.rail').hidden=true;
  $('main').prepend($('outcomes-home'));placeBrand($('main'));
  // The way back names the page's topic or outcome, or says only "The page" when that read fails.
  const place=async scope=>{
    const href=routeHref({kind:scope.kind,id:scope.id,page:route.id});
    try { return {href,title:scope.kind==='topic'?(await pipelineView('topic',{topic_id:scope.id})).topic.title:(await pipelineView('workspace',{workspace_id:scope.id})).workspace.title}; }
    catch { return {href,title:'The page'}; }
  };
  // Route construction supplies the binding port; only actual saved words
  // need the shared controller, and a retired run must not create one.
  const passages={
    bind(entry,state){if(!retired)notebookPassagesOf().bind(entry,state);},
    openEditor(entry,state){return !retired&&notebookPassagesOf().openEditor(entry,state);}
  };
  const page=new NotebookPage({host:$('deck-page'),header:{eyebrow:$('workspace-name'),title:$('topic-title'),description:$('topic-description')},
    item:route.id,read:pipelineView,send:pipelineSend,place,deleteUI:notebookDeleting,closeDeleted:async page=>{page.close();page.writing.close();await page.writing.serial;await page.store.close();return openDestination({kind:page.source.owner_scope.kind,id:page.source.owner_scope.id},'the Notebook page’s topic or outcome');},askIn:notebookAskIn,api,bootstrap,startNotebook:options=>notebookStartsOf().show(options),mode:route.card?'cards':route.view,viewPreference:notebookViewsOf(),passages});
  linkOwnerScope = () => page.source?.owner_scope;
  linkNotice = words => page.say(words, 'attention');
  shell.guard(()=>Boolean(page.writing?.journalPending||page.writing?.journalError));
  $('deck-page').hidden=false;
  await followCommits(()=>page.load())();
  if(route.card && page.base)page.pickCardId(route.card);
  if(route.write==='new' && page.base && !page.base.body && !page.readOnly) page.focusAfterRename();
  document.body.dataset.ready='true';
}
// An outcome's Measurements: every check's readings by release (docs/targets.md). The rail
// shows this outcome, as on its pipeline page; the page and the rail read again on every commit.
async function initializeMeasurementsPage(route) {
  status('');
  drawFeed(false,'topic-pending','inline-composer');
  $('measurements-page').hidden=false;
  topicNavigation=new TopicNavigation({current:route,navigateTarget:target=>shell.leave(routeHref(target))});
  const page=new MeasurementsPage({host:$('measurements-page'),header:{eyebrow:$('workspace-name'),title:$('topic-title'),description:$('topic-description')},workspace:route.id,read:pipelineView});
  enableNewTopic(route.id);
  topicRail=new TopicRail({reader:bootstrap.actor,nameOf:displayActor,pageMax:pageMax(),pages:new TopicPages(bootstrap.instance_id,route.id,null),host:$('topics'),more:$('more-topics'),
    retry:$('retry-topics'),message:$('topics-status'),...topicFolds(),key:$('topics-key'),denied:error=>readFailure(error).kind==='forbidden',
    read:async args=>checkedView(await readTopicList(railListView,args),bootstrap.instance_id),
    open:(id,title,message,at)=>openDestination(topicTarget(id,message,at),title)});
  pagesInPlace(route.id,()=>{});
  outcomeScope=new OutcomeScope({workspaceId:route.id,kind:'measurements',rail:document.querySelector('.rail'),home:$('outcomes-home'),attention,open:openDestination,
    sections:[pipelineSection(route.id,false),{name:'topics',node:$('topic-navigation'),load:()=>topicRail.load()},skillsSection(route.id)]});
  placeBrand(document.querySelector('.rail'));
  await followCommits(async()=>(await Promise.all([outcomeScope.load(),page.load()])).every(read=>read!==false))();
  document.body.dataset.ready='true';
}
// A skill's or tool's page (docs/skills-and-tools.md): in its home outcome, whose
// rail it shows when the reader can read the home; with no rail otherwise, the
// logo block and "← Outcomes" head it. The page and the rail read again on every commit.
async function initializeToolPage(route) {
  status('');
  for(const id of ['topic-people','messages','topic-pending','inline-composer'])$(id).hidden=true;
  topicNavigation=new TopicNavigation({current:route,navigateTarget:target=>shell.leave(routeHref(target))});
  const page=new ToolPage({host:$('tool-page'),header:{eyebrow:$('workspace-name'),title:$('topic-title'),description:$('topic-description')},toolId:route.tool,
    instanceId:bootstrap.instance_id,read:pipelineView,send:pipelineSend,open:openDestination});
  await page.load();
  const homeReadable=page.answer?.tool.home.readable===true&&page.answer.tool.home.workspace_id===route.id;
  if(homeReadable) {
    enableNewTopic(route.id);
    topicRail=new TopicRail({reader:bootstrap.actor,nameOf:displayActor,pageMax:pageMax(),pages:new TopicPages(bootstrap.instance_id,route.id,null),host:$('topics'),more:$('more-topics'),
      retry:$('retry-topics'),message:$('topics-status'),...topicFolds(),key:$('topics-key'),denied:error=>readFailure(error).kind==='forbidden',
      read:async args=>checkedView(await readTopicList(railListView,args),bootstrap.instance_id),
      open:(id,title,message,at)=>openDestination(topicTarget(id,message,at),title)});
    pagesInPlace(route.id,()=>{});
    here={workspaceId:route.id,title:page.answer.tool.home.title,view:null,conversation:false};
  }
  outcomeScope=new OutcomeScope({workspaceId:route.id,kind:'skill',homeReadable,rail:document.querySelector('.rail'),home:$('outcomes-home'),attention,open:openDestination,
    sections:homeReadable?[pipelineSection(route.id,false),{name:'topics',node:$('topic-navigation'),load:()=>topicRail.load()},skillsSection(route.id,route.tool)]:[]});
  if(homeReadable)placeBrand(document.querySelector('.rail'));
  else { document.querySelector('.rail').hidden=true;$('main').prepend($('outcomes-home'));placeBrand($('main')); }
  await followCommits(async()=>(await Promise.all([outcomeScope.load(),page.load()])).every(read=>read!==false))();
  document.body.dataset.ready='true';
}
function notebookCreator(host, scope) {
  return new NotebookCreate({ host, scope, start: (scope, options) => {
    const windows = notebookWindowsOf();
    if (!windows.draft && windows.current()) notebookSheet?.close();
    return windows.start(scope, { ...options, dockedDraft: true });
  } });
}
// A card's ask goes to the page's topic, or to its outcome's conversation, and to an agent there (docs/decks.md).
let notebookStarts=null;
function notebookStartsOf(){return notebookStarts??=new NotebookStarts({api,bootstrap,read:pipelineView,open:openDestination});}
async function notebookAskIn(scope, { reuseCurrentTopic = false } = {}) {
  const topicId = scope.kind === 'topic' ? scope.id : (await pipelineView('conversation', { workspace_id: scope.id })).conversation?.topic_id;
  if (!topicId) return null;
  const room = reuseCurrentTopic && topic?.id === topicId && views?.participants
    ? { topic, participants: views.participants }
    : await pipelineView('topic', { topic_id: topicId });
  return { topicId, title: room.topic?.title, agents: room.participants.filter(person => person.kind === 'agent' && person.enabled).map(person => person.actor_id) };
}
let notebookPassages = null;
function notebookPassagesOf() {
  return notebookPassages ??= new NotebookPassages({ template: $('quote-selection'), quote: quoteNotebookPassage });
}
function notebookQuoteNotice(what) {
  const line = notebookSheet?.showing && notebookSheet.current?.pageNotice;
  if (line) showLine(line, what); else status(what);
}
// Links to Notebook pages follow the page's owner. A pending quote instead
// opens its exact page revision in the Reader of its confirmed reply topic.
function notebookQuoteRoute(route) {
  if (route.kind !== 'topic' || !route.page || !route.revision) return false;
  try { return Boolean(new NotebookQuoteTransfer(bootstrap).forRoute(route)); }
  catch { return false; }
}
async function quoteNotebookPassage(choice, opener) {
  try {
    // Reuse the hosting topic's destination, or the Notebook's existing
    // topic/conversation destination when this page has no composer.
    const topicId = topic && views ? topic.id : (await notebookAskIn(choice.owner_scope))?.topicId;
    if (!topicId) throw Error('The page has no conversation to quote into.');
    new NotebookQuoteTransfer(bootstrap).keep(topicId, choice);
    if (topic && views) {
      const open = () => openSource(choice.source, opener);
      if (notebookSheet?.showing && notebookSheet.dialog.contains(opener)) await notebookSheet.quoteWith(open);
      else await open();
    } else {
      await openDestination({ kind: 'topic', id: topicId, page: choice.source.id, revision: String(choice.source.revision) },
        'the page quote', opener, false, { notebookQuote: true });
    }
  } catch (error) { notebookQuoteNotice(error); }
}
function receiveNotebookQuote(presentation) {
  if (!topic || presentation.source?.source_ref?.kind !== 'memory') return;
  let transfer, pending;
  try { transfer = new NotebookQuoteTransfer(bootstrap); pending = transfer.forSource(topic.id, presentation.source); }
  catch (error) { reader.notice(error); return; }
  if (!pending) return;
  if (presentation.sourceUnavailable || presentation.availabilityUnconfirmed) return;
  const editor = presentation.editors.reply, before = editor.draft.quotes.length;
  const contiguous = presentation.source.body.includes(pending.choice.text), parts = pending.choice.parts;
  if (!contiguous && (!Array.isArray(parts) || parts.join('') !== pending.choice.text ||
      parts.some(part => !presentation.source.body.includes(part)))) {
    reader.notice('The selected passage could not be matched to this page revision.'); return;
  }
  // Remove the exact intent before the synchronous edit. A storage refusal
  // leaves both draft and intent untouched, so a reload cannot quote twice.
  try { if (!transfer.claim(pending)) return; }
  catch (error) { reader.notice([error, 'The selected passage is kept for retry.']); return; }
  try {
    if (contiguous) reader.quoteFrom(pending.choice.source, { ...pending.choice, revision: pending.choice.source.revision });
    // Hidden image/detail/stack lines split the displayed selection into
    // exact source substrings; the existing composer joins their writing.
    else reader.quoteInto(parts, null, pending.choice.source.revision);
  } catch (error) { reader.notice(error); }
  finally {
    if (editor.draft.quotes.length === before) {
      try { transfer.restore(pending); }
      catch (error) { reader.notice([error, 'The passage could not be kept for retry.']); }
    }
  }
}
// A Notebook page in the composer over the page being read (item 396; notebook-sheet.mjs): the full page's
// Text and Cards, saving and recovery. The page showing is read again on every commit; one closed is not.
function notebookSheetOf() {
  if (notebookSheet) return notebookSheet;
  notebookSheet = new NotebookSheet({
    read: pipelineView,
    make: (id, host, header, idSuffix, revisionShown) =>
      new NotebookPage({ host, header, item: id, pagePinItems, read: pipelineView, send: pipelineSend, askIn: notebookAskIn, api, bootstrap,
        startNotebook: options => notebookStartsOf().show(options), viewPreference: notebookViewsOf(), deleteUI: notebookDeleting,
        idSuffix: idSuffix + '-' + id, shortKeys: true, revisionShown, passages: notebookPassagesOf(),
        place: async scope => ({ href: routeHref({ kind: scope.kind, id: scope.id, page: id }), title: '' }) }),
    closeDeleted: page => {
      if (notebookSheet.current === page) { notebookSheet.close(); notebookSheet.current = null; }
      const target = { ...shell.route() };
      if (target.page === page.item) { delete target.page; history.replaceState(history.state, '', routeHref(target)); }
      page.more.remove(); page.host.remove(); page.close();
    },
    popOut: page => page && run(() => floatNotebook(page.item, { bottomRight: true, opener: notebookSheet.place?.opener })),
    dockable: true,
    fullHref: (id, mode) => routeHref({ kind: 'cards', id, ...(mode === 'text' ? { view: 'text' } : {}) }),
    feed: topic && views ? { topicId: topic.id, read: (name, args) => pipelineView(name, args),
      open: (id, message) => openDestination({ kind: 'topic', id, message, land: true }, 'the dossier') } : null,
    // A stack in the open topic opens in its Reader over the feed; one elsewhere opens its topic's page.
    openStack: async (topicId, messageId, land = false) => {
      if (topic && views && topicId === topic.id) { await openSource({ kind: 'message', id: messageId }, $('main')); return true; }
      await openDestination({ kind: 'topic', id: topicId, message: messageId, ...(land ? { land: true } : {}) }, 'the reply');
      if (land && !retired) return true; // A refused navigation brings the kept sheet back here.
      return false;
    },
    goBack: address => openDestination(parseRoute(new URL(address, location.href)), 'the Notebook page'),
    // A topic's page records reads as its Reader did; an outcome's page as its pages opened in place do.
    reads: () => pageReads ?? pageHere?.reads ?? null,
    bootstrap: typeof bootstrap !== 'undefined' ? bootstrap : null,
    externalStarChanges: typeof shellOwnsActorChanges === 'function' ? shellOwnsActorChanges : () => false,
    source: async ref => checkedView(await api.view('source', ref, { readClass: 'foreground' }), bootstrap.instance_id) });
  shell.guard(() => notebookSheet.holds());
  const sheet = notebookSheet;
  if (typeof live !== 'undefined') live?.listen(event => sheet.actorStars?.observe(event));
  followCommits(async () => (await Promise.all(sheet.pages().map(page => sheet.followed(page)))).every(read => read !== false));
  return notebookSheet;
}
const visibleRailTagControl = control => control?.getClientRects().length &&
  getComputedStyle(control).visibility === 'visible' && !control.closest('[inert]');

function railTagAnchor(rail, row, resolveAnchor) {
  const section = row.closest('details');
  return {
    resolveAnchor, watchAnchor: rail,
    focusFallback: () => [
      rail.querySelector('.tag-switch[aria-pressed=true]'),
      rail.querySelector('.rail-tag-clear'),
      section?.querySelector('.things-disclosure'),
      ...rail.querySelectorAll('.things-disclosure, #things-close'),
      $('things-open'),
    ].find(visibleRailTagControl),
  };
}

function railDossierTagAnchor(rail, row, id) {
  const group = row.closest('.things-sec, .archive-shelf');
  const attribute = row.hasAttribute('data-open-dossier') ? 'data-open-dossier' : 'data-id';
  const isRow = candidate => candidate.getAttribute(attribute) === id &&
    dossierRailRow(candidate) === candidate && visibleRailTagControl(candidate);
  return railTagAnchor(rail, row, () => isRow(row) ? row :
    [...(group?.querySelectorAll(`[${attribute}]`) ?? [])].find(isRow));
}

let railTagCommands = null;

async function messageAttachmentMenuActions(file, anchor, active, notice) {
  const handles = shell.handles;
  if (!handles || retired) return [];
  const current = () => active() && shell.handles === handles && !retired &&
    handles.current?.() !== false && handles.readable?.() !== false;
  const items = [];
  if (topic?.id === file.topic_id && bootstrap.actor_kind === 'human' && canReadOpenDossiers()) {
    const resource = { target: { media_id: file.attachment.id, topic_id: file.topic_id }, title: file.attachment.name };
    items.push({ label: 'Tags…', glyph: 'dossier', keys: '⌥T', act: () => {
      if (current()) tagRailResource(anchor, anchor, resource);
    } });
  }
  const plan = await fileArchive.prepare(handles, file, current).catch(() => null);
  if (plan && current()) items.push(fileArchive.item(handles, plan, current, (words, undo) => {
    if (!undo) { notice(words); return; }
    const line = node('span', words, 'attachment-action-notice');
    line.setAttribute('role', 'status');
    const restore = button('Undo', async () => {
      try { await undo(); line.remove(); handles.menuChanged?.(); }
      catch (error) { if (line.isConnected) notice(error); }
    });
    line.append(' ', restore);
    (anchor.closest('.attachments, .reader-picture, .card-images') ?? anchor.parentElement)?.after(line);
  }));
  return items;
}

function tagRailResource(row, focusTarget = row, resource = row?.railTagResource) {
  const handles = shell.handles, rail = row?.closest?.('#things');
  if (!topic || !registry || !handles || !resource || resource.writable === false ||
      !canReadOpenDossiers() || bootstrap.actor_kind !== 'human' || handles.topic?.id !== topic.id) return false;
  const target = resource.target, workspace = topic.workspace_id;
  if (target.link_seq === undefined ? target.topic_id !== topic.id : target.workspace_id !== workspace) return false;
  const identity = JSON.stringify(target);
  if (!visibleRailTagControl(row)) return false;
  const locate = () => rail ? [...rail.querySelectorAll(railTagRowSelector)]
    .find(item => item.railTagResource?.writable !== false && JSON.stringify(item.railTagResource?.target) === identity && visibleRailTagControl(item))
    : visibleRailTagControl(row) ? row : null;
  const focusedImage = focusTarget?.matches?.('img.image-thumb');
  const current = () => shell.handles === handles && canReadOpenDossiers() &&
    handles.current?.() !== false && handles.readable?.() !== false;
  dossierTags?.close();
  dossierTags = openDossierTagPicker({
    anchor: row, ...(rail ? railTagAnchor(rail, row, locate)
      : { resolveAnchor: locate, watchAnchor: row.closest('article, dialog') ?? row.parentElement }), isCurrent: current,
    resolveFocus: present => focusedImage && visibleRailTagControl(present.querySelector('img.image-thumb'))
      ? present.querySelector('img.image-thumb') : present,
    dossierName: resource.title, outcomeName: here?.title || 'this outcome',
    loadTags: async () => ({ name: resource.title, tags: target.media_id ? [] : locate()?.railTagResource?.tags ?? [] }),
    readNames: prefix => handles.view('dossier_tag_names', {
      workspace_id: workspace, ...target, prefix, ...(target.media_id && !prefix ? { include_applied: true } : {}),
    }, 'foreground'),
    writeTag: (tag, applied, callbacks) => {
      if (!current()) return;
      const { authority_id, authority_epoch } = registry.runtime.current;
      const envelope = { v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(),
        kind: 'stack.tag', target, args: { name: tag.name, applied },
        expected: { tag_revision: tag.tag_revision, authority: { authority_id, authority_epoch } } };
      callbacks.pending();
      railTagCommands ??= new RailMenuCommands();
      railTagCommands.send(handles, envelope).then(receipt => {
        const result = receipt.result;
        if (!result || !Object.entries(target).every(([key, value]) => result[key] === value) ||
            typeof result.key !== 'string' || typeof result.name !== 'string' ||
            result.applied !== applied || !Number.isSafeInteger(result.tag_revision))
          throw Error('The saved tag could not be confirmed.');
        callbacks.committed(result);
        if (current() && (!handles.live?.connected || !result.changed)) {
          if (target.media_id) shell.filesChanged(target.topic_id);
          else shell.notebookTagsChanged();
          stackFeed?.shelf?.refresh();
        }
      }).catch(callbacks.refused);
    },
  });
  if (rail) placeRailTagPicker(rail);
  return true;
}

function placeRailTagPicker(rail) {
  dossierTags.root.style.zIndex = String(Math.max(
    Number(getComputedStyle(dossierTags.root).zIndex) || 0, (Number(getComputedStyle(rail).zIndex) || 0) + 1));
}

let railNotebook = null;
function notebookRailMenu() {
  return railNotebook ??= new NotebookRailMenu({
    tag: tagRailResource,
    loaded: id => openedNotebook(id),
    open: (id, options) => openNotebook(id, options),
    mode: id => notebookViewsOf().get(id),
    layout: () => {
      if (notebookSheet) return { ...notebookSheet, docked: notebookSheet.canDock() && notebookSheet.dockWanted, canDock: () => notebookSheet.canDock() };
      const canDock = Boolean(topic && views && globalThis.matchMedia?.('(min-width: 1280px)').matches);
      return { canDock: () => canDock, docked: canDock && notebookDockWanted(), dossiers: Boolean(topic && views) };
    },
    current: handles => !retired && shell.handles === handles && handles?.readable?.() !== false,
    notice: words => panes.outline?.menus.notice(words), noticeLine: () => panes.outline?.message,
    changed: () => panes.outline?.notebookStars.refresh(),
  });
}

function shellOwnsActorChanges() {
  return Boolean((typeof commitReload !== 'undefined' && commitReload) ||
    (typeof shell !== 'undefined' && shell.handles?.outcomeChanges) ||
    (typeof panes !== 'undefined' && panes.outline?.handles && panes.outline.sidebarChanges?.enabled));
}

function observeOpenNotebookStars(stars) {
  void notebookWindows?.observeMemoryStars(stars);
  void notebookSheet?.observeMemoryStars(stars);
  for (const sheet of wikiNotebookSheets?.values() ?? []) void sheet.observeMemoryStars(stars);
}

function openedNotebook(id) {
  return wikiNotebookSheets?.get(id)?.current ?? notebookWindows?.windows.get(id)?.page ??
    (notebookSheet?.current?.item === id && !notebookSheet.current.writing?.closed ? notebookSheet.current : null);
}

function notebookWindowsOf() {
  if (notebookWindows) return notebookWindows;
  const route = shell.route();
  const windows = notebookWindows = new NotebookWindows({
    layer: $('message-windows'), api, bootstrap, scope: JSON.stringify([route.kind, route.id, route.member]),
    current: imageWindowsCurrent,
    currentTopic: () => topic?.id,
    externalStarChanges: shellOwnsActorChanges,
    sheetOwns: id => Boolean(wikiNotebookSheets?.get(id)?.current || notebookSheet?.current?.item === id || notebookSheet?.leaving.has(id)),
    make: (id, host, header, mode, closeDeleted) => new NotebookPage({
      host, header, item: id, pagePinItems, read: (name, args) => windows.readView(name, args), send: pipelineSend,
      askIn: scope => notebookAskIn(scope, { reuseCurrentTopic: true }), api, bootstrap,
      startNotebook: options => notebookStartsOf().show(options), viewPreference: notebookViewsOf(),
      deleteUI: notebookDeleting, closeDeleted, mode, idSuffix: '-window-' + id, shortKeys: true,
      passages: notebookPassagesOf(), place: async scope => ({ href: routeHref({ ...scope, page: id }), title: '' }),
    }),
    openFull: page => openDestination({ kind: 'cards', id: page.item, ...(page.mode === 'text' && { view: 'text' }) }, 'the Notebook page'),
    openMobile: (id, options) => notebookSheetOf().open(id, { ...options, fullScreen: true }),
    dock: entry => run(() => dockNotebook(entry)),
    open: (route, opener) => openNotebook(route.id, { write: route.write, opener }),
    read: pipelineView,
    readPage: async source => (pageReads ?? pageHere?.reads)?.opened(source),
    readSource: ref => pipelineView('source', ref),
    created: (id, scope) => {
      if (scope.kind === 'topic' && scope.id === topic?.id) panes.things?.createdNotebookPage?.(id);
      else if (scope.kind === 'workspace') {
        if (scope.id === topicKnowledge?.outcomeSections?.workspace) void topicKnowledge.outcomeSections.createdPage(id);
        else if (scope.id === outcomeReferences?.scope) outcomeReferences.createdNotebookPage(id);
      }
    },
  });
  shell.guard(() => windows.holds());
  const refresh = reloader(() => windows.refresh());
  live?.listen(event => {
    windows.actorStars.observe(event);
    if (document.visibilityState !== 'visible') return;
    if (refreshesContent(event)) run(refresh);
    else if (refreshesReading(event)) run(() => windows.refreshTalks());
  });
  return windows;
}

async function keepNotebookRenames() {
  await notebookSheet?.keepRenames();
  for (const sheet of wikiNotebookSheets?.values() ?? []) await sheet.keepRenames();
  await notebookWindows?.keepRenames();
}

async function openNotebook(id, options = {}) {
  const opened = await showNotebook(id, options);
  // All three surfaces have now loaded, restored scroll and focused the page.
  if (opened && options.passage && !options.card) await openedNotebook(id)?.landOnPassage(options.passage);
  return opened;
}

async function showNotebook(id, options) {
  const retiring = wikiNotebookLeaving?.get(id);
  if (retiring) await retiring;
  const inline = wikiNotebookSheets?.get(id);
  if (inline?.current) {
    const page = inline.current;
    if (page.openingLoad) await page.openingLoad;
    if (inline.current !== page || !inline.showing) return false;
    // On phones the fact card makes the inline editor inert. Its normal
    // close path can refuse to leave an unfinished discussion.
    if (options.passage && !options.card) {
      const card = options.opener?.closest('dialog.wiki-fact-card-host[open]');
      card?.requestClose();
      if (card?.open) return false;
    }
    if (options.mode) page.switchView(options.mode);
    if (options.card) page.pickCardId(options.card);
    if (options.write === 'first') page.focusAfterRename();
    else if (options.write === 'new' && page.base && !page.base.body && !page.readOnly && !page.editing) page.focusAfterRename();
    else inline.focus(page, false);
    return true;
  }
  const windows = notebookWindowsOf();
  if (!windows.current()) return false;
  if (!windows.desktop.matches) {
    await windows.close(windows.windows.get(id));
    await windows.leaving.get(id)?.settle;
    return windows.current() && windows.openMobile(id, options);
  }
  const leaving = windows.leaving.get(id);
  if (leaving) await leaving.settle;
  if (!windows.current()) return false;
  if (windows.windows.has(id)) {
    if (reader?.dialog.open) await reader.close('parent');
    return windows.windows.has(id) ? windows.open(id, options) : showNotebook(id, options);
  }
  if (windows.draft?.dockedDraft) windows.draft.requestClose();
  if (windows.draft?.dockedDraft) return false;
  return notebookSheetOf().open(id, { ...options, beside: true });
}

async function dockNotebook(entry) {
  const windows = notebookWindowsOf();
  if (!windows.current() || !windows.wide.matches || !await entry.loading || windows.windows.get(entry.id) !== entry) return false;
  if (windows.draft?.dockedDraft) windows.draft.requestClose();
  if (!windows.current() || !windows.wide.matches || windows.draft?.dockedDraft) return false;
  const sheet = notebookSheetOf();
  const page = windows.detach(entry);
  return page && sheet.open(page.item, { beside: true, opener: entry.opener, adopted: page });
}

function composerStarCallbacks() {
  return {
    starBehindComposerBackdrop: event => panes.outline?.dossiers.starBehindBackdrop(event),
    composerBackdropClicked: (event, star) => panes.outline?.dossiers.openWindowFromBackdrop(event, star),
  };
}

function floatStarredPage(id, opener) {
  const windows = notebookWindowsOf();
  if (!windows.desktop.matches) {
    panes.outline?.menus.notice('Widen this page to open note windows.', opener);
    return true;
  }
  if (!windows.canOpen(id) || windows.draft?.dockedDraft) return false;
  void run(() => floatNotebook(id, { opener, bottomRight: true, acrossTopics: true }));
  return true;
}

const openingStarredDossiers = new Set();
function floatStarredDossier({ id: topicId, message: root }, opener) {
  const windows = messageWindows;
  if (!windows) return false;
  if (!windows.desktop.matches) {
    panes.outline?.menus.notice('Widen this page to open dossier windows.', opener);
    return true;
  }
  if (!windows.current()) return false;
  if (topicId !== topic?.id) return windows.openRemote(topicId, root, { opener });
  const open = () => {
    if (!windows.openDossierWindow(root, { opener }) && windows.canOpen()) {
      status('The dossier window could not be opened here.');
    }
  };
  if (feedMessages().has(root)) {
    open();
  } else if (!openingStarredDossiers.has(root) && windows.canOpen()) {
    const current = () => windows === messageWindows && windows.current() && opener.isConnected;
    openingStarredDossiers.add(root);
    void run(async () => {
      try {
        const loaded = await loadDossierMembers(root, null, null, current, { background: true, pin: root });
        if (!current()) return;
        if (loaded) open();
        else status('The dossier window could not be opened here.');
      } finally {
        openingStarredDossiers.delete(root);
      }
    });
  }
  return true;
}

async function floatNotebook(id, options, source = wikiNotebookSheets?.get(id)) {
  const retiring = wikiNotebookLeaving?.get(id);
  if (retiring) await retiring;
  const windows = notebookWindowsOf();
  if (!windows.canOpen(id) || windows.draft?.dockedDraft) return false;
  if (reader?.dialog.open) await reader.close('parent');
  const leaving = windows.leaving.get(id);
  if (leaving) await leaving.settle;
  if (!windows.canOpen(id) || windows.draft?.dockedDraft) return false;
  const sheet = source?.current ? source : notebookSheet;
  if (sheet?.leaving.has(id)) await sheet.release(id);
  if (!windows.canOpen(id)) return false;
  const page = sheet?.current;
  if (page?.item === id && sheet.detach(page)) options = { ...options, adopted: page };
  return windows.open(id, options);
}

let wikiNotebookSheets, wikiNotebookLeaving;
function wikiNotebookSheet(id, host, { make, prepareAdopt, current, onMove, opener }) {
  if (!wikiNotebookSheets) {
    wikiNotebookSheets = new Map();
    wikiNotebookLeaving = new Map();
    shell.guard(() => [...wikiNotebookSheets.values()].some(sheet => sheet.holds()));
  }
  const sheets = wikiNotebookSheets;
  let notes;
  const sheet = new NotebookSheet({
    inlineHost: host, inlineDetached: onMove, make, read: pipelineView, bootstrap, dockable: true,
    externalStarChanges: shellOwnsActorChanges,
    fullHref: (page, mode) => routeHref({ kind: 'cards', id: page, ...(mode === 'text' && { view: mode }) }),
    goBack: address => openDestination(parseRoute(new URL(address, location.href)), 'the Notebook page'),
    reads: () => pageReads ?? pageHere?.reads ?? null,
    source: ref => pipelineView('source', ref),
    dockInline: page => run(async () => {
      const windows = notebookWindowsOf();
      if (windows.draft?.dockedDraft) windows.draft.requestClose();
      if (windows.draft?.dockedDraft) return;
      const rail = notebookSheetOf();
      if (!current() || !sheet.canDock() || !sheet.detach(page)) return;
      return rail.open(id, { opener, beside: true, adopted: page });
    }),
    popOut: page => run(async () => {
      if (!current() || !page) return;
      return floatNotebook(id, { opener, bottomRight: true }, sheet);
    }),
  });
  sheets.set(id, sheet);
  return {
    options: {
      pagePinItems, viewPreference: notebookViewsOf(), deleteUI: notebookDeleting, askIn: notebookAskIn,
      startNotebook: options => notebookStartsOf().show(options),
      place: async scope => ({ href: routeHref({ ...scope, page: id }), title: '' }),
      passages: notebookPassagesOf(),
    },
    async show() {
      if (sheet.current) return sheet.current;
      await wikiNotebookLeaving.get(id);
      if (!current()) return null;
      const windows = notebookWindowsOf();
      const entry = windows.windows.get(id);
      if (entry) await entry.loading;
      if (!current()) return null;
      const rail = notebookSheet?.current?.item === id ? notebookSheet : null;
      if (entry?.page && (entry.page === notes || prepareAdopt(entry.page))) {
        const adopted = windows.detach(entry);
        if (adopted) return notes = sheet.attachInline(id, adopted);
      }
      const railPage = rail?.current;
      if (railPage && (railPage === notes || prepareAdopt(railPage)) && rail.detach(railPage)) {
        return notes = sheet.attachInline(id, railPage);
      }
      await Promise.all([windows.close(entry), rail?.release(id) ?? notebookSheet?.release(id)]);
      await windows.leaving.get(id)?.settle;
      if (!current()) return null;
      return notes = sheet.attachInline(id);
    },
    owns: page => sheet.current === page,
    ready: page => sheet.restoreInline(page),
    dispose: () => {
      if (sheets.get(id) === sheet) sheets.delete(id);
      const owned = Boolean(sheet.current);
      const pending = sheet.retire();
      if (!owned) return;
      wikiNotebookLeaving.set(id, pending);
      void pending.then(() => {
        if (wikiNotebookLeaving.get(id) === pending) wikiNotebookLeaving.delete(id);
      });
    },
  };
}

// An outcome's Notebook page opening in place, on a page of the outcome's with no
// topic of its own: the outcome's page, its pipeline, its Measurements, a new topic.
function pagesInPlace(workspace,recorded) {
  const page = shell.page;
  const reads=new PageReads({recorded,send:(id,revision)=>{
    const {authority_id,authority_epoch}=bootstrap.authority;
    return api.command({v:1,instance_id:bootstrap.instance_id,operation_id:crypto.randomUUID(),kind:'memory.read',
      target:{item_id:id},expected:{authority:{authority_id,authority_epoch}},args:{revision}});
  }});
  pageHere=new PageHere({host:$('page-here'),reads,read:ref=>pipelineView('source',ref),status:id=>pipelineView('memory_status',{item_id:id}),media:pageImage,cards:id=>routeHref({kind:'cards',id,view:'text'}),passages:notebookPassagesOf(),
    pictureMenu: notebookPictureMenu, fileTiles: (host, source, current, notice) =>
      paintSentAttachmentTiles(host, (source.attachments ?? []).filter(file => !isPictureAttachment(file) || file.removal),
        notebookAttachmentOptions(source, () => !retired && shell.page === page && host.isConnected && current(), notice))});pageHereOutcome=workspace;
  const shown=pageHere;followCommits(()=>shown.follow());
}
// The outcome's own page lists its Notebook pages first, each opening
// in the composer over it; the side rail lists none (docs/notebook-pages.md).
let notebookViews=null;
function notebookViewsOf(){return notebookViews??=new NotebookViews(bootstrap);}
function outcomePages(workspace,recorded) {
  pagesInPlace(workspace,recorded);
  return new OutcomeReferences({scope:workspace,host:$('outcome-references'),create:()=>notebookCreator($('outcome-references'),{kind:'workspace',id:workspace}),list:$('outcome-references-list'),more:$('more-references'),
    message:$('outcome-references-status'),menuHandles:()=>!retired ? shell.handles : null,pageMax:pageMax(),viewPreference:notebookViewsOf(),denied:error=>readFailure(error).kind==='forbidden',painted:shown=>outcomePageLayout?.notes(shown),
    read:args=>pipelineView('memory_items',{owner_scope:{kind:'workspace',id:workspace},...args}),
    currentPage:id=>pipelineView('memory_current',{item_id:id}),open:(ref,row)=>run(()=>openNotebook(ref.id,{opener:row}))});
}
// An outcome's team, which its owner and its coordinator may change. The owner
// cannot be removed, so the owner's chip is fixed.
let teamPanel=null,purposeLine=null,teamInvite=null,headlessSeats=null,headlessGuardPage=null,teamReadSerial=0;
async function paintTeam(workspace,refresh,loaded=()=>{}) {
  const serial=++teamReadSerial;
  const send=(id,present)=>setPresence('workspace.member_set',{workspace_id:workspace.id},'workspace_revision',workspace.version,{actor_id:id,present})
    .then(receipt=>{run(refresh);return receipt;});
  if(!teamPanel){
    teamPanel=new PeoplePanel({choiceName:personChoice,host:$('team-people'),label:'Add someone to this outcome\'s team',named:participantName,fixed:()=>[teamPanel.owner],light:wakeLight,pill:participantPill,dismissible:true,
      read:()=>readMembers(api,bootstrap.instance_id,workspace.id),candidates:()=>directoryPeople,opened:()=>refreshDirectory()});
  }
  Object.assign(teamPanel,{owner:workspace.owner_id,add:id=>send(id,true),remove:id=>send(id,false)});
  let members,failed=null;
  const wakes = wakeLights.load();
  try { members=await readMembers(api,bootstrap.instance_id,workspace.id); }
  catch(error) { failed=error;members=teamPanel.people; }
  await wakes;
  if(serial!==teamReadSerial||retired)return;
  if(failed)teamPanel.error=`The team could not be read: ${failed.message}`;
  teamPanel.paint(members,organises(workspace,bootstrap.actor));teamPanel.error='';
  if(teamInvite?.outcome!==workspace.id){
    headlessSeats?.dispose();
    if(teamInvite)teamPanel.extraChoices=teamPanel.extraChoices.filter(choice=>choice!==teamInvite.opener);
    const opener=node('button','+ New agent','choice-chip');
    opener.type='button';
    opener.onclick=()=>run(()=>openDestination({kind:'team',id:workspace.id,newAgent:'1'},'New agent',opener));
    teamInvite={outcome:workspace.id,opener,paint(mayAdd){opener.hidden=!mayAdd;}};
    $('team-invite').replaceChildren();
    $('team-invite').hidden=true;
    (teamPanel.extraChoices??=[]).push(opener);
    headlessSeats=new HeadlessSeatControl({panel:teamPanel,api,bootstrap,workspace:{id:workspace.id,version:workspace.version},
      existingOnly:true});
  }
  const teamPage=shell.page;
  headlessSeats.current=()=>!retired&&shell.page===teamPage;
  headlessSeats.added=()=>run(refresh);
  if(headlessGuardPage!==teamPage){headlessGuardPage=teamPage;shell.guard(()=>shell.page===teamPage&&Boolean(headlessSeats?.unprotectedWriting));}
  teamInvite.paint(organises(workspace,bootstrap.actor));
  teamPanel.paintChoices();
  $('team-heading').href = routeHref({ kind: 'team', id: workspace.id });
  $('outcome-team').hidden=false;
  loaded(members);
  await headlessSeats.refresh({id:workspace.id,version:workspace.version},members,workspace.owner_id===bootstrap.actor);
  return !failed;
}
// New topic is one title line in the topic list: Return starts the topic with
// the reader in it and opens it; people and the first message are added there.
let topicLine=null;
function enableNewTopic(workspace) {
  $('new-topic').disabled=false;
  if(topicLine?.workspace===workspace)return;
  let starter=new TopicStart({api,bootstrap,workspace});
  const line=new OneLine({id:'new-topic-title',label:'Title of the new topic',placeholder:'New topic title',className:'rail-line',
    submit:async (title,inBackground)=>{
      const landing=landingSerial, id=await starter.start(title);
      starter=new TopicStart({api,bootstrap,workspace});line.input.value='';
      const open=!inBackground&&!retired&&landing===landingSerial&&line.root.isConnected;
      close(open);
      if(open)await openDestination({kind:'topic',id},title);
      else if(inBackground&&!retired)void topicRail?.load(false,true);
    }});
  topicLine?.close(false);
  const close=lineFromButton({button:$('new-topic'),after:$('new-topic').closest('.rail-heading'),line});
  topicLine={workspace,close};
}
async function initializeOpeningPage(route) {
  drawFeed(false,'topic-pending','inline-composer');
  $('outcome-page').hidden=false;$('topic-title').textContent='New topic';$('topic-description').textContent='Write privately, then Send to create the topic.';
  const answer=checkedView(await api.view('workspace',{workspace_id:route.workspace},{readClass:'foreground'}),bootstrap.instance_id);
  if(answer.workspace?.id!==route.workspace)throw Error('The chosen outcome could not be confirmed.');
  $('workspace-name').textContent=answer.workspace.title;
  const store=await openOpeningStore({instanceId:bootstrap.instance_id,actor:bootstrap.actor});
  // Core owns the opening; a committed publication opens its topic.
  const draft=new OpeningDraft({api,bootstrap,store,workspace:route.workspace,opening:route.opening,topic:route.topic,source:route.from??null,
    published:receipt=>shell.leave(routeHref({kind:'topic',id:receipt.result.topic.id}))});
  topicNavigation=new TopicNavigation({current:route,beforeLeave:(target,title)=>draft.leave(target,title),navigateTarget:target=>shell.leave(routeHref(target))});
  const view=new OpeningView({host:$('outcome-page'),draft,workspace:answer.workspace,open:openDestination});
  shell.guard(()=>draft.unprotected);
  window.addEventListener('pagehide',()=>{draft.cancelSave();store.close();});
  await view.run(()=>draft.load());
  if(draft.editable)view.title.focus();
  view.run(()=>view.loadMembers());view.run(()=>draft.loadSource());
  // The rail beside the writing shows this outcome. Each commit reloads it and
  // reads the opening once; the draft takes a change from another device or
  // tab only while it holds no unsaved writing.
  enableNewTopic(route.workspace);
  topicRail=new TopicRail({reader:bootstrap.actor,nameOf:displayActor,pageMax:pageMax(),pages:new TopicPages(bootstrap.instance_id,route.workspace,null),host:$('topics'),more:$('more-topics'),
    retry:$('retry-topics'),message:$('topics-status'),...topicFolds(),key:$('topics-key'),denied:error=>readFailure(error).kind==='forbidden',
    read:async args=>checkedView(await readTopicList(railListView,args),bootstrap.instance_id),
    open:(id,title,message,at)=>openDestination(topicTarget(id,message,at),title)});
  pagesInPlace(route.workspace,()=>{});
  here={workspaceId:route.workspace,title:answer.workspace.title,view:null,conversation:false};
  outcomeScope=new OutcomeScope({workspaceId:route.workspace,kind:'opening',rail:document.querySelector('.rail'),home:$('outcomes-home'),attention,open:openDestination,
    sections:[{name:'topics',node:$('topic-navigation'),load:()=>topicRail.load()},skillsSection(route.workspace)]});
  placeBrand(document.querySelector('.rail'));
  await followCommits(async()=>(await Promise.all([outcomeScope.load(),draft.follow().catch(()=>false)])).every(read=>read!==false))();
  document.body.dataset.ready='true';
}
async function ensureIntentJournal() {
  if(intentJournal)return intentJournal;
  if(!intentOpening)intentOpening=openIntentJournal({instanceId:bootstrap.instance_id,actor:bootstrap.actor}).then(value=>{
    intentJournal=value;window.addEventListener('pagehide',()=>value.close());return value;
  }).finally(()=>intentOpening=null);
  return intentOpening;
}
async function initializeUnfinished(route) {
  const host=$('unfinished-work');host.hidden=false;
  if(route.kind==='workspace'){
    const list=new UnfinishedOpenings({host,instanceId:bootstrap.instance_id,workspace:route.id,open:openDestination,
      read:args=>api.view('openings',args,{readClass:'foreground'})});
    return list.load();
  }
  try{await showUnfinished({host,journal:await ensureIntentJournal(),open:openDestination});}
  catch(error){host.textContent='Unfinished work on this browser is unavailable. '+error.message;}
}
async function initializeCreationPage(route) {
  drawFeed(false,'topic-pending','inline-composer','topic-navigation');
  $('outcome-page').hidden=false;$('topic-title').textContent='New outcome';$('topic-description').textContent='Create a place for related topics.';
  const intents=await ensureIntentJournal();
  outcomeCreation=new OutcomeCreation({api,bootstrap,journal:intents,intentId:route.intent});
  initializeOutcomeNavigation();const reload=followCommits(()=>outcomeRail.load());
  try { await outcomeCreation.load(); }
  catch(error) {
    // Another tab is starting this form: say so, and open it here once that tab lets go.
    if(!outcomeCreation.waiting)throw error;
    blockingStatus(error);run(reload);document.body.dataset.ready='true';
    if(!await outcomeCreation.waiting)return;
    blockingStatus('');
  }
  topicNavigation=new TopicNavigation({current:route,beforeLeave:(target,title)=>outcomeCreation.leave(target,title),navigateTarget:target=>shell.leave(routeHref(target))});
  const confirmed=async row=>{
    const answer=checkedView(await api.view('workspace',{workspace_id:row.workspace},{readClass:'foreground'}),bootstrap.instance_id);
    if(answer.workspace?.id!==row.workspace||answer.workspace.owner_id!==bootstrap.actor)throw Error('The created outcome detail could not be confirmed. Keep its original receipt.');
    $('workspace-name').textContent=answer.workspace.title;
  };
  const form=new CreateOutcomeView({host:$('outcome-page'),creation:outcomeCreation,open:openDestination,confirmed});
  if(outcomeCreation.row.phase==='confirmed')await form.run(()=>confirmed(outcomeCreation.row));
  shell.guard(()=>outcomeCreation.writable&&Boolean(outcomeCreation.pending||outcomeCreation.dirty||outcomeCreation.storageError));
  await reload();document.body.dataset.ready='true';
}
window.addEventListener('pagehide', closeSettingsPeople);
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  if (!bootstrap?.person) return shell.leave();
  if (!retired && deviceSettings.showing('People')) void showSettingsPeople();
});
// The feed and the pencil sheet share one hold, even when the sheet moves out
// of the feed. Its capture handler consumes the hold's click before either tap.
const cancelThumbHold = menuDoor($('main'), target => target.closest('[data-thumb-chip]'), chip => {
  if (chip.dataset.thumbNames) noteAt(chip, 'Thumbs-up: ' + chip.dataset.thumbNames, document, 'reaction-names-popover');
}, { context: false });
window.addEventListener('pagehide', cancelThumbHold);
// Every shown time follows the viewer's day: at midnight today's "4:40 AM"
// becomes "Yesterday 4:40 AM", with a topic's list held where the reader was.
const stopDays = watchDays({ doc: document, win: window, repaint: () => {
  const paint = () => {
    repaintTimes(document);
    stackFeed?.arrange();
    openDossiers?.paint();
    panes.outline?.dossiers.repaintPictureTitles();
    topicAgents?.day?.repaintPictureTitles();
    forYouWindow?.repaintPictureTitles();
    if (registry?.current) paintReaderTitle();
  };
  return registry ? keepListAnchor(paint) : paint();
} });
document.addEventListener('ask-review-age', () => {
  if (retired || !topic) return;
  if (views?.topic) views.paint('acts');
  if (registry?.current) paintReaderTitle();
});
// A run ends as a page unloads, or as a move in place ends it: its live feed,
// its watchers and its timers stop with it.
window.addEventListener('pagehide', () => { anchorWatch?.stop(); live?.stop(); stopReadTracking(); unheard(); stackFeed?.dispose(); stopDays(); });
// A start that fails says why, with a way to start again from nothing: the
// reload runs start afresh. Settles true when the page started.
// ? opens the short guide to the pointer and keys, on every page (interaction-guide.mjs).
document.addEventListener('keydown', event => { if (asksForGuide(event)) { event.preventDefault(); guide.open(); } });
function begin(starting = start) {
  guide.offer($('instance-label'));
  return thisRun.started = Promise.resolve().then(starting).then(() => true, error => {
    const again = node('button', 'Reload this page'); again.type = 'button'; again.id = 'start-reload'; again.onclick = () => shell.leave();
    blockingStatus([error, again]);
    shell.failed(thisRun);
    return false;
  });
}
begin();
