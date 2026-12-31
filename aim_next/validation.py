from __future__ import annotations

import re

from .contract import LIMITS, Refusal, _identifier, _json, _revision


PEOPLE_COMMANDS = {
    "people.register": "_command_people_register",
    "people.setup_link": "_command_people_setup_link",
    "people.revoke_passkey": "_command_people_revoke_passkey",
    "people.sign_out_all": "_command_people_sign_out_all",
    "people.set_enabled": "_command_people_set_enabled",
}
PEOPLE_VIEWS = {
    "people_admin": {"cursor", "limit"},
    "people_passkeys": {"person_id", "cursor", "limit"},
    "people_sessions": {"person_id", "cursor", "limit"},
}

COMMANDS = {
    **PEOPLE_COMMANDS,
    "folder.create": "_command_folder_create",
    "folder.rename": "_command_folder_rename",
    "folder.delete": "_command_folder_delete",
    "folder.edit_undo": "_command_folder_edit_undo",
    "folder.move": "_command_folder_move",
    "folder.move_undo": "_command_folder_move_undo",
    "folder.place": "_command_folder_place",
    "folder.place_undo": "_command_folder_place_undo",
    "knowledge.add": "_command_knowledge_add",
    "knowledge.supersede": "_command_knowledge_supersede",
    "knowledge.retire": "_command_knowledge_retire",
    "knowledge.recall": "_command_knowledge_recall",
    "knowledge.research": "_command_knowledge_research",
    "knowledge.research_agent": "_command_knowledge_research_agent",
    "knowledge.page_create": "_command_knowledge_page_create",
    "knowledge.wiki_page_create": "_command_knowledge_wiki_page_create",
    "knowledge.wiki_page_create_undo": "_command_knowledge_wiki_page_create_undo",
    "knowledge.page_notes_open": "_command_knowledge_page_notes_open",
    "knowledge.page_notes_pause": "_command_knowledge_page_notes_pause",
    "knowledge.page_rename": "_command_knowledge_page_rename",
    "knowledge.page_retire": "_command_knowledge_page_retire",
    "knowledge.page_restore": "_command_knowledge_page_restore",
    "knowledge.page_done": "_command_knowledge_page_done",
    "knowledge.page_description_set": "_command_knowledge_page_description_set",
    "knowledge.page_link": "_command_knowledge_page_link",
    "knowledge.page_link_undo": "_command_knowledge_page_link_undo",
    "knowledge.page_view_set": "_command_knowledge_page_view_set",
    "knowledge.page_picture_set": "_command_knowledge_page_picture_set",
    "knowledge.page_picture_remove": "_command_knowledge_page_picture_remove",
    "knowledge.page_picture_decide": "_command_knowledge_page_picture_decide",
    "knowledge.page_picture_undo": "_command_knowledge_page_picture_undo",
    "knowledge.task_add": "_command_knowledge_task_add",
    "knowledge.field_add": "_command_knowledge_field_add",
    "knowledge.task_done_set": "_command_knowledge_task_done_set",
    "knowledge.place": "_command_knowledge_place",
    "wiki.create": "_command_wiki_create",
    "wiki.build": "_command_wiki_build",
    "wiki.update": "_command_wiki_update",
    "wiki.archive": "_command_wiki_archive",
    "wiki.restore": "_command_wiki_restore",
    "wiki.ran": "_command_wiki_ran",
    "wiki.tell_keeper": "_command_wiki_tell_keeper",
    "wiki.file_dossier": "_command_wiki_file_dossier",
    "wiki.reading_mode_set": "_command_wiki_reading_mode_set",
    "knowledge.wiki_questions": "_command_knowledge_wiki_questions",
    "knowledge.propose": "_command_knowledge_propose",
    "knowledge.record_proposed": "_command_knowledge_record_proposed",
    "knowledge.record_undo": "_command_knowledge_record_undo",
    "knowledge.dismiss_proposed": "_command_knowledge_dismiss_proposed",
    "knowledge.keep_set_aside": "_command_knowledge_keep_set_aside",
    "knowledge.dismiss_wiki_suggestion": "_command_knowledge_dismiss_wiki_suggestion",
    "knowledge.undo_wiki_suggestion_dismiss": "_command_knowledge_undo_wiki_suggestion_dismiss",
    "knowledge.pin": "_command_knowledge_pin",
    "knowledge.link": "_command_knowledge_link",
    "knowledge.confirm": "_command_knowledge_confirm",
    "knowledge.mark_wrong": "_command_knowledge_mark_wrong",
    "schedule.save": "_command_schedule_save",
    "release_card.create": "_command_release_card_create", "release_card.update": "_command_release_card_update",
    "performance.record": "_command_performance_record",
    "imessage_chat.change": "_command_imessage_chat_change",
    "for_you.release_ack": "_command_for_you_release_ack",
    "for_you.wiki_deadline_ack": "_command_for_you_wiki_deadline_ack",
    "for_you.check": "_command_for_you_check", "for_you.uncheck": "_command_for_you_uncheck",
    "current_rule.update": "_command_current_rule_update",
    "pipeline.clock_record": "_command_pipeline_clock_record",
    "pipeline.day_cover_set": "_command_pipeline_day_cover_set",
    "pipeline.day_cover_refresh": "_command_pipeline_day_cover_refresh",
    "pipeline.audit_window_set": "_command_pipeline_audit_window_set",
    "pipeline.checks_watch": "_command_pipeline_checks_watch",
    **{"assessment."+name: "_command_assessment_"+name for name in ("request","attach","finish","renew","abandon")},
    "agent.execution": "_command_agent_execution",
    "agent_prompt.save": "_command_agent_prompt_save",
    "agent_invitation.sign_in": "_command_agent_invitation_sign_in",
    "agent_roles.set": "_command_agent_roles_set",
    "agent.retire": "_command_agent_retire",
    "agent.retire_undo": "_command_agent_retire_undo",
    "workspace.create": "_command_workspace_create",
    "workspace.delegation_set": "_command_workspace_delegation_set",
    "workspace.member_set": "_command_workspace_member_set",
    "workspace.agent_invite": "_command_workspace_agent_invite",
    "outside_agent.invite": "_issue_outside_agent",
    "outside_agent.revoke": "_command_outside_agent_revoke",
    "outside_agent.reissue": "_reissue_outside_agent",
    "workspace.hosted_seat_add": "_command_workspace_hosted_seat_add",
    "workspace.hosted_seat_retry": "_command_workspace_hosted_seat_retry",
    "workspace.hosted_seat_end": "_command_workspace_hosted_seat_end",
    "workspace.hosted_seat_runtime_set": "_command_workspace_hosted_seat_runtime_set",
    "workspace.hosted_seat_refresh": "_command_workspace_hosted_seat_refresh",
    "workspace.hosted_seat_refresh_delegate_set": "_command_workspace_hosted_seat_refresh_delegate_set",
    "workspace.owner_set": "_command_workspace_owner_set",
    "workspace.update": "_command_workspace_update",
    "workspace.link_set": "_command_workspace_link_set",
    "workspace.link_batch_remove": "_command_workspace_link_batch_remove",
    "workspace.link_batch_undo": "_command_workspace_link_batch_undo",
    "draft.save": "_command_draft_save",
    "note.save": "_command_note_save",
    "submission.prepare": "_command_submission_prepare",
    "submission.keep_discarded_reply": "_command_submission_keep_discarded_reply",
    "submission.resolve": "_command_submission_resolve",
    "submission.set_aside": "_command_submission_set_aside",
    "reply_draft_history.clear": "_command_reply_draft_history_clear",
    "reply_draft_history.restore": "_command_reply_draft_history_restore",
    "dm.open": "_command_dm_open",
    "topic.create_and_send": "_command_topic_create_and_send",
    "message.send": "_command_message_send",
    "message.post": "_command_message_post",
    "message.withdraw": "_command_message_withdraw", "message.keep_ask": "_command_message_keep_ask",
    "message.unsend": "_command_message_unsend", "message.retract": "_command_message_retract",
    "message.resolve": "_command_message_resolve",
    "ask.snooze": "_command_ask_snooze", "ask.unsnooze": "_command_ask_unsnooze",
    "message.edit": "_command_message_edit",
    "message.design": "_command_message_design",
    "message.refresh": "_command_message_refresh",
    "message.edit_open": "_command_message_edit_open", "message.edit_draft": "_command_message_edit_draft",
    "message.edit_close": "_command_message_edit_close",
    "topic.read_through": "_command_topic_read_through",
    "participation.set": "_command_participation_set",
    "topic.update": "_command_topic_update",
    "topic.pulse": "_command_topic_pulse",
    "topic.pulse_refresh": "_command_topic_pulse_refresh",
    "topic.pulse_cadence": "_command_topic_pulse_cadence",
    "outcome.pulse": "_command_outcome_pulse",
    "outcome.pulse_refresh": "_command_outcome_pulse_refresh",
    "outcome.pulse_cadence": "_command_outcome_pulse_cadence",
    "image.star": "_command_image_star",
    "topic_pin.set": "_command_topic_pin_set",
    "delivery.ack": "_command_delivery_ack",
    "memory.create": "_command_memory_create", "memory.revise": "_command_memory_revise",
    "memory.read": "_command_memory_read",
    "memory.star": "_command_memory_star", "memory.delete": "_command_memory_delete",
    "memory.batch": "_command_memory_batch", "memory.batch_undo": "_command_memory_batch_undo",
    "memory.move": "_command_memory_move", "memory.copy": "_command_memory_copy", "memory.transfer.undo": "_command_memory_transfer_undo",
    "media.begin": "_command_media_begin", "media.publish": "_command_media_publish",
    "opening.save": "_command_opening_save", "opening.publish": "_command_opening_publish",
    "opening.discard": "_command_opening_discard",
    "message.mark": "_command_message_mark",
    "message.thumb": "_command_message_thumb", "message.answer": "_command_message_answer",
    "message.react": "_command_message_react",
    "message.choose": "_command_message_choose",
    "message.no_response": "_command_message_no_response",
    "message.close_stale": "_command_message_close_stale",
    "message.reopen_stale": "_command_message_reopen_stale",
    "message.answered_in": "_command_message_answered_in",
    "health.attention": "_command_health_attention",
    "color.set": "_command_color_set", "outcome.color_set": "_command_outcome_color_set",
    "responsibility.set": "_command_responsibility_set",
    "workspace.coordinator_set": "_command_workspace_coordinator_set",
    "pipeline.configure": "_command_pipeline_configure",
    "pipeline.move_approver": "_command_pipeline_move_approver",
    "pipeline.stages_set": "_command_pipeline_stages_set",
    "pipeline.item_add": "_command_pipeline_item_add",
    "pipeline.source_add": "_command_pipeline_source_add",
    "pipeline.item_edit": "_command_pipeline_item_edit",
    "pipeline.item_move": "_command_pipeline_item_move",
    "pipeline.piece_start": "_command_pipeline_piece_start",
    "pipeline.freeze": "_command_pipeline_freeze",
    "pipeline.landing_path_record": "_command_pipeline_landing_path_record",
    "pipeline.landing_path_compare": "_command_pipeline_landing_path_compare",
    "pipeline.landing_path_offer": "_command_pipeline_landing_path_offer",
    "pipeline.piece_move": "_command_pipeline_piece_move",
    "pipeline.stage_enter": "_command_pipeline_stage_enter",
    "pipeline.stage_note": "_command_pipeline_stage_note",
    "pipeline.release_group_offer": "_command_pipeline_release_group_offer",
    "pipeline.release_group_merge_gate": "_command_pipeline_release_group_merge_gate",
    "pipeline.release_group_record": "_command_pipeline_release_group_record",
    "pipeline.release_plan_choose": "_command_pipeline_release_plan_choose",
    "pipeline.combine": "_command_pipeline_combine",
    "pipeline.piece_finish": "_command_pipeline_piece_finish",
    "target.propose": "_command_target_propose",
    "target.settle": "_command_target_settle",
    "check.define": "_command_check_define",
    "check.report": "_command_check_report",
    "check.accept_worse": "_command_check_accept_worse",
    "problem.file": "_command_problem_file",
    "problem.cover": "_command_problem_cover",
    "outcome.kind_set": "_command_outcome_kind_set",
    "outcome.reach": "_command_outcome_reach",
    "outcome.end_set": "_command_outcome_end_set",
    "outline.order_set": "_command_outline_order_set",
    "rail.dimming_set": "_command_rail_dimming_set",
    "outcome.unfollow_set": "_command_outcome_unfollow_set",
    "person.prose_set": "_command_person_prose_set",
    "dossier_rail_view.set": "_command_dossier_rail_view_set",
    "dossier_order.set": "_command_dossier_order_set",
    "dossier_settings.set": "_command_dossier_settings_set",
    "dossier_defaults.set": "_command_dossier_defaults_set",
    "stack.clear_new": "_command_stack_clear_new",
    "message.star": "_command_message_star", "message.deal": "_command_message_deal", "message.fold": "_command_message_fold",
    "message.fold_through": "_command_message_fold_through",
    "stack.archive_for": "_command_stack_archive_for",
    "stack.aside": "_command_stack_aside", "stack.place": "_command_stack_place", "stack.level": "_command_stack_level", "stack.name": "_command_stack_name", "stack.join": "_command_stack_join",
    "stack.trash": "_command_stack_act", "stack.tag": "_command_stack_tag", "stack.batch": "_command_stack_batch",
    "stack.batch_undo": "_command_stack_batch_undo", "stack.hide": "_command_stack_hide",
    "action.notice_seen": "_command_action_notice_seen",
    "action.schedule": "_command_action_schedule",
    "action.run": "_command_action_run", "action.result": "_command_action_result",
    "stack.cover": "_command_stack_cover", "stack.move": "_command_stack_move",
    "cover_trial.set": "_command_cover_trial_set",
    "dossier_wake.set": "_command_dossier_wake_set",
    "stack.birth": "_command_stack_birth",
    "stack.cover_refresh": "_command_stack_cover_refresh",
    "tool.use": "_command_tool_use", "tool.link": "_command_tool_link", "tool.record": "_command_tool_record",
}
EXPECTED = {"agent_invitation.sign_in": set(), "release_card.create": set(), "release_card.update": {"message_revision"}, "current_rule.update": {"rule_revision", "item_revision"},"workspace.link_set": {"link_revision"},**{"assessment."+name:set() for name in ("request","attach","finish","renew","abandon")},"agent.execution": {"execution_revision"}, "agent.retire": set(), "agent.retire_undo": set(), "workspace.create": {"workspace_revision"}, "draft.save": {"draft_revision", "reply_through"},
            "note.save": {"note_revision"}, "topic_pin.set": set(), "image.star": {"star_revision"}, "submission.prepare": {"draft_revision", "reply_archive_confirmed", "reply_through", "reply_edit_commit"},
            "submission.resolve": set(), "submission.set_aside": set(), "submission.keep_discarded_reply": {"reply_through"},
            "reply_draft_history.clear": set(), "reply_draft_history.restore": set(),
            "dm.open": set(),
            "participation.set": {"topic_revision"}, "topic.update": {"topic_revision", "topic_fields"}, "message.send": set(), "topic.create_and_send": set(), "delivery.ack": set(),
            "message.post": {"open_destination", "pencil_draft"}, "message.withdraw": set(), "message.unsend": set(), "message.retract": set(), "message.resolve": set(), "topic.read_through": set(), "message.edit": {"message_revision"}, "message.refresh": {"message_revision"}, "message.design": {"design_revision"},
            "message.edit_open": set(), "message.edit_draft": {"session_revision"}, "message.edit_close": set(),
            "memory.create": {"item_revision"}, "memory.revise": {"item_revision"}, "memory.read": set(), "memory.star": {"star_revision"}, "memory.delete": {"item_revision"},
            "memory.batch": set(), "memory.batch_undo": set(),
            "workspace.link_batch_remove": set(), "workspace.link_batch_undo": set(),
            "memory.move": {"item_revision"}, "memory.copy": {"item_revision", "copy_revision"}, "memory.transfer.undo": {"item_revision", "copy_revision"},
            "media.begin": {"media_revision"}, "media.publish": {"media_revision"},
            "workspace.member_set": {"workspace_revision"}, "workspace.owner_set": {"workspace_revision"},
            "workspace.agent_invite": {"workspace_revision"},
            "outside_agent.invite": {"topic_revision"},
            "outside_agent.reissue": {"topic_revision"},
            "workspace.hosted_seat_add": {"workspace_revision"},
            "workspace.hosted_seat_retry": {"seat_revision"},
            "workspace.hosted_seat_end": {"seat_revision"},
            "workspace.hosted_seat_runtime_set": {"seat_revision"},
            "workspace.hosted_seat_refresh": {"workspace_revision"},
            "workspace.update": {"workspace_revision"}, "opening.save": {"opening_revision"},
            "opening.publish": {"opening_revision"}, "opening.discard": {"opening_revision"},
            "message.mark": {"mark_revision"}, "color.set": {"color_revision"}, "outcome.color_set": {"color_revision"},
            "message.react": {"emoji_revision"},
            "message.thumb": {"thumb_revision", "message_revision"}, "message.answer": {"answer_revision", "message_revision"},
            "message.choose": {"message_revision"}, "message.no_response": {"message_revision"},
            "message.close_stale": {"message_revision"}, "message.reopen_stale": set(),
            "message.answered_in": set(),
            "health.attention": set(),
            "responsibility.set": {"responsibility_revision"}, "workspace.coordinator_set": {"workspace_revision"},
            "pipeline.configure": {"pipeline_revision"},
            "pipeline.move_approver": {"pipeline_revision"},
            "pipeline.stages_set": {"pipeline_revision"},
            "pipeline.item_add": set(),
            "pipeline.source_add": {"item_revision"},
            "pipeline.item_edit": {"item_revision"},
            "pipeline.item_move": {"item_revision"},
            "pipeline.piece_start": set(),
            "pipeline.freeze": {"piece_revision"},
            "pipeline.landing_path_record": {"piece_revision"},
            "pipeline.landing_path_compare": {"piece_revision"},
            "pipeline.landing_path_offer": {"piece_revision"},
            "pipeline.piece_move": {"piece_revision"},
            "pipeline.stage_enter": {"piece_revision"},
            "pipeline.stage_note": {"piece_revision"},
            "pipeline.release_group_offer": {"release_plan_revision"},
            "pipeline.release_group_merge_gate": {"release_plan_revision"},
            "pipeline.release_group_record": {"release_plan_revision"},
            "pipeline.release_plan_choose": {"release_plan_revision"},
            "pipeline.combine": set(),
            "pipeline.piece_finish": {"piece_revision"},
            "target.propose": {"target_revision"},
            "target.settle": {"target_revision"},
            "check.define": {"checks_revision"},
            "check.report": set(),
            "check.accept_worse": {"checks_revision"},
            "problem.file": set(),
            "problem.cover": {"problem_revision"},
            "outcome.kind_set": {"workspace_revision"},
            "outcome.reach": {"workspace_revision"},
            "outcome.end_set": {"workspace_revision"},
            "outline.order_set": {"order_revision"},
            "rail.dimming_set": {"dim_revision"},
            "outcome.unfollow_set": {"unfollow_revision"},
            "person.prose_set": set(),
            "dossier_rail_view.set": {"rail_view_revision"},
            "dossier_order.set": {"order_revision"},
            "dossier_settings.set": {"settings_revision"},
            "dossier_defaults.set": {"default_revision"},
            "stack.clear_new": set(),
            "message.star": {"star_revision"}, "message.deal": {"deal_revision"}, "message.fold": {"fold_revision"}, "message.fold_through": {"fold_revision"}, "stack.aside": {"aside_revision", "place_revision"},
            "stack.archive_for": {"request_revision"},
            "stack.place": {"place_revision"}, "stack.level": {"level_revision"}, "stack.name": {"name_revision"}, "stack.join": {"join_revision"},
            "stack.trash": {"trash_revision"}, "stack.tag": {"tag_revision"}, "stack.batch": set(),
            "stack.batch_undo": set(), "stack.hide": set(),
            "action.notice_seen": set(), "action.schedule": {"cover_revision"}, "action.run": {"cover_revision"}, "action.result": set(),
            "stack.cover": {"cover_revision"}, "stack.cover_refresh": {"cover_revision"},
            "stack.birth": {"name_revision", "cover_revision"},
            "stack.move": {"move_revision", "source_topic_id"},
            "tool.use": set(), "tool.link": set(), "tool.record": set()}
REQUIRED_EXPECTED = {"release_card.update": "message_revision", "current_rule.update": "rule_revision","workspace.link_set": "link_revision","agent.execution": "execution_revision", "draft.save": "draft_revision", "note.save": "note_revision",
                     "submission.prepare": "draft_revision", "submission.keep_discarded_reply": "reply_through", "participation.set": "topic_revision",
                     "memory.create": "item_revision", "memory.revise": "item_revision", "image.star": "star_revision", "memory.star": "star_revision", "memory.delete": "item_revision",
                     "memory.move": "item_revision", "memory.copy": "item_revision", "memory.transfer.undo": "item_revision",
                     "media.begin": "media_revision", "media.publish": "media_revision",
                     "workspace.member_set": "workspace_revision", "workspace.owner_set": "workspace_revision",
                     "workspace.agent_invite": "workspace_revision",
                     "outside_agent.invite": "topic_revision",
                     "outside_agent.reissue": "topic_revision",
                     "workspace.hosted_seat_add": "workspace_revision",
                     "workspace.hosted_seat_retry": "seat_revision",
                     "workspace.hosted_seat_end": "seat_revision",
                     "workspace.hosted_seat_runtime_set": "seat_revision",
                     "workspace.hosted_seat_refresh": "workspace_revision",
                     "workspace.update": "workspace_revision", "opening.save": "opening_revision",
                     "opening.publish": "opening_revision", "opening.discard": "opening_revision",
                     "message.mark": "mark_revision", "color.set": "color_revision", "outcome.color_set": "color_revision", "message.edit": "message_revision", "message.refresh": "message_revision", "message.design": "design_revision",
                     "message.edit_draft": "session_revision",
                     "message.react": "emoji_revision", "message.thumb": "thumb_revision", "message.answer": "answer_revision",
                     "message.choose": "message_revision", "message.no_response": "message_revision",
                     "message.close_stale": "message_revision", "stack.archive_for": "request_revision",
                     "responsibility.set": "responsibility_revision", "workspace.coordinator_set": "workspace_revision",
                     "outline.order_set": "order_revision",
                     "rail.dimming_set": "dim_revision",
                     "outcome.unfollow_set": "unfollow_revision",
                     "dossier_rail_view.set": "rail_view_revision",
                     "dossier_order.set": "order_revision",
                     "dossier_settings.set": "settings_revision",
                     "dossier_defaults.set": "default_revision",
                     "message.star": "star_revision", "message.deal": "deal_revision", "message.fold": "fold_revision", "message.fold_through": "fold_revision", "stack.aside": "aside_revision",
                     "stack.place": "place_revision", "stack.level": "level_revision", "stack.name": "name_revision", "stack.join": "join_revision",
                     "stack.trash": "trash_revision", "stack.tag": "tag_revision",
                     "stack.move": "move_revision", "stack.cover": "cover_revision", "stack.cover_refresh": "cover_revision"}
EXPECTED["workspace.delegation_set"] = set()
EXPECTED["workspace.hosted_seat_refresh_delegate_set"] = set()
EXPECTED["pipeline.clock_record"] = {"clock_revision"}
EXPECTED["pipeline.day_cover_set"] = {"day_cover_revision"}
EXPECTED["pipeline.day_cover_refresh"] = {"day_cover_revision"}
EXPECTED["pipeline.audit_window_set"] = {"audit_window_revision"}
EXPECTED["pipeline.checks_watch"] = set()
EXPECTED["performance.record"] = set()
EXPECTED["imessage_chat.change"] = {"chat_seq"}
REQUIRED_EXPECTED["imessage_chat.change"] = "chat_seq"
EXPECTED["for_you.release_ack"] = set()
EXPECTED["for_you.wiki_deadline_ack"] = set()
EXPECTED["topic.pulse"] = {"pulse_revision"}
EXPECTED["topic.pulse_refresh"] = {"pulse_revision"}
EXPECTED["topic.pulse_cadence"] = {"cadence_revision"}
REQUIRED_EXPECTED["topic.pulse_cadence"] = "cadence_revision"
REQUIRED_EXPECTED["topic.pulse"] = "pulse_revision"
EXPECTED["outcome.pulse"] = {"pulse_revision"}
EXPECTED["outcome.pulse_refresh"] = {"pulse_revision"}
EXPECTED["outcome.pulse_cadence"] = {"cadence_revision"}
REQUIRED_EXPECTED["outcome.pulse_cadence"] = "cadence_revision"
REQUIRED_EXPECTED["outcome.pulse"] = "pulse_revision"
EXPECTED["ask.snooze"] = set()
EXPECTED["ask.unsnooze"] = set()
EXPECTED["for_you.check"] = set()
EXPECTED["for_you.uncheck"] = {"checking_question_id"}
EXPECTED["message.keep_ask"] = set()
EXPECTED["schedule.save"] = {"schedule_revision"}
EXPECTED["agent_prompt.save"] = {"prompt_revision"}
EXPECTED["agent_roles.set"] = {"role_revision"}
EXPECTED.update({kind: set() for kind in PEOPLE_COMMANDS})
EXPECTED["outside_agent.revoke"] = set()
for kind in ("folder.create", "folder.place", "folder.place_undo", "folder.move_undo", "folder.edit_undo"):
    EXPECTED[kind] = set()
EXPECTED["folder.place"] = {"folder_revision", "order_revision"}
for kind in ("folder.rename", "folder.delete", "folder.move"):
    EXPECTED[kind] = {"folder_revision"}
    REQUIRED_EXPECTED[kind] = "folder_revision"
EXPECTED["wiki.build"] = set()
EXPECTED["wiki.create"] = EXPECTED["wiki.ran"] = EXPECTED["wiki.tell_keeper"] = EXPECTED["wiki.file_dossier"] = set()
for kind in ("wiki.update", "wiki.archive", "wiki.restore", "wiki.reading_mode_set"):
    EXPECTED[kind] = {"topic_revision"}
    REQUIRED_EXPECTED[kind] = "topic_revision"
EXPECTED["knowledge.add"] = EXPECTED["knowledge.recall"] = EXPECTED["knowledge.research"] = set()
EXPECTED["knowledge.page_notes_open"] = set()
EXPECTED["knowledge.page_restore"] = {"page_revision"}
REQUIRED_EXPECTED["knowledge.page_restore"] = "page_revision"
EXPECTED["knowledge.page_notes_pause"] = {"item_revision"}
REQUIRED_EXPECTED["knowledge.page_notes_pause"] = "item_revision"
for kind in ("knowledge.page_create", "knowledge.wiki_page_create", "knowledge.wiki_page_create_undo",
             "knowledge.page_link", "knowledge.page_link_undo",
             "knowledge.page_rename", "knowledge.page_retire", "knowledge.page_done",
             "knowledge.propose", "knowledge.record_proposed", "knowledge.record_undo",
             "knowledge.dismiss_wiki_suggestion", "knowledge.undo_wiki_suggestion_dismiss",
             "knowledge.research_agent", "knowledge.task_add", "knowledge.field_add", "knowledge.wiki_questions"):
    EXPECTED[kind] = set()
for kind in ("knowledge.page_rename", "knowledge.page_retire", "knowledge.page_done"):
    EXPECTED[kind] = {"page_revision"}
for kind in ("knowledge.supersede", "knowledge.retire", "knowledge.pin", "knowledge.link",
             "knowledge.page_description_set",
             "knowledge.confirm", "knowledge.mark_wrong", "knowledge.place",
             "knowledge.dismiss_proposed", "knowledge.keep_set_aside", "knowledge.task_done_set"):
    EXPECTED[kind] = {"fact_revision"}
    REQUIRED_EXPECTED[kind] = "fact_revision"
EXPECTED["knowledge.page_view_set"] = {"view_revision"}
REQUIRED_EXPECTED["knowledge.page_view_set"] = "view_revision"
for kind in ("knowledge.page_picture_set", "knowledge.page_picture_remove",
             "knowledge.page_picture_decide", "knowledge.page_picture_undo"):
    EXPECTED[kind] = {"picture_revision"}
    REQUIRED_EXPECTED[kind] = "picture_revision"
REQUIRED_EXPECTED["pipeline.clock_record"] = "clock_revision"
REQUIRED_EXPECTED["pipeline.day_cover_set"] = "day_cover_revision"
REQUIRED_EXPECTED["pipeline.day_cover_refresh"] = "day_cover_revision"
REQUIRED_EXPECTED["pipeline.audit_window_set"] = "audit_window_revision"
REQUIRED_EXPECTED["pipeline.landing_path_record"] = "piece_revision"
REQUIRED_EXPECTED["pipeline.landing_path_compare"] = "piece_revision"
REQUIRED_EXPECTED["pipeline.landing_path_offer"] = "piece_revision"
REQUIRED_EXPECTED["pipeline.release_group_offer"] = "release_plan_revision"
REQUIRED_EXPECTED["pipeline.release_group_merge_gate"] = "release_plan_revision"
REQUIRED_EXPECTED["pipeline.release_group_record"] = "release_plan_revision"
REQUIRED_EXPECTED["pipeline.release_plan_choose"] = "release_plan_revision"
REQUIRED_EXPECTED["action.schedule"] = REQUIRED_EXPECTED["action.run"] = "cover_revision"
REQUIRED_EXPECTED["stack.birth"] = "name_revision"
REQUIRED_EXPECTED["schedule.save"] = "schedule_revision"
REQUIRED_EXPECTED["agent_prompt.save"] = "prompt_revision"
REQUIRED_EXPECTED["agent_roles.set"] = "role_revision"
VIEWS = {
    **PEOPLE_VIEWS,
    "imessage_chats": {"ask_id", "after"},
    "outside_agent": {"agent_id"},
    "knowledge": {"topic_id", "cursor", "limit"},
    "outcome_knowledge_facts": {"workspace_id", "cursor", "limit"},
    "outcome_knowledge_wikis": {"workspace_id", "cursor", "limit"},
    "outcome_knowledge_pages": {"workspace_id", "cursor", "limit", "recent_id"},
    "knowledge_fact": {"fact_id", "source_offset"},
    "knowledge_research": {"wiki_id", "section", "cursor"},
    "knowledge_subject_messages": {"topic_id", "kind", "ref", "cursor", "limit"},
    "knowledge_subject_counts": {"topic_id", "kind", "refs"},
    "knowledge_subject_destination": {"topic_id", "kind", "ref"},
    "knowledge_page": {"page_id", "wiki_id", "section", "history", "disputed", "sources", "discussions",
                       "fact_id", "pinned", "page_subject", "fields", "cursor", "limit"},
    "knowledge_page_discussion_counts": {"wiki_id", "page_id", "refs", "disputed"},
    "knowledge_page_sources": {"page_id", "cursor", "limit", "documents"},
    "knowledge_page_photos": {"wiki_id", "page_id", "cursor", "limit", "overview"},
    "knowledge_page_source_facts": {"page_id", "kind", "ref", "cursor", "limit"},
    "knowledge_question_answers": {"wiki_id", "page_id", "fact_id", "cursor", "limit"},
    "knowledge_page_view": {"page_id", "section", "wiki_id", "cursor", "limit", "settings_only", "prefer_list", "preview",
                            "timeline_day_ms"},
    "knowledge_task_history": {"fact_id", "cursor", "limit"},
    "knowledge_page_mentions_in": {"page_id", "cursor", "limit"},
    "knowledge_page_note_mentions": {"page_id", "cursor", "limit"},
    "knowledge_page_note_facts": {"page_id", "cursor", "limit", "include_source"},
    "knowledge_page_dossiers": {"page_id", "cursor", "limit"},
    "knowledge_page_linked_from": {"page_id", "cursor", "limit"},
    "knowledge_page_duplicates": {"workspace_id", "name", "limit", "prefix", "wiki_id"},
    "knowledge_page_destination": {"wiki_id", "from_page_id", "page_id"},
    "knowledge_page_kinds": {"workspace_id", "cursor", "limit"},
    "knowledge_proposed": {"wiki_id", "tonight", "set_aside", "set_by", "query", "dossier_id", "table", "include_named_pages",
                           "notes_page_id", "request_page_id", "placement", "fact_id", "task", "include_labels",
                           "cursor", "limit"},
    "wiki_dossier_offer": {"wiki_id", "message_id"},
    "wiki_dossier_wikis": {"message_id", "done_only", "include_named_pages", "cursor", "limit"},
    "knowledge_citation": {"fact_id", "dossier_id"},
    "knowledge_recall": {"operation_id"},
    "knowledge_wiki": {"wiki_id", "run_ask_id"},
    "wiki_totals": {"wiki_id"},
    "knowledge_wiki_check": {"wiki_id"},
    "knowledge_wiki_setup": {"topic_id"},
    "knowledge_wiki_suggestions": {"wiki_id", "cursor"},
    "knowledge_wikis": {"topic_id", "cursor", "limit", "unread_refs"},
    "knowledge_wiki_contents": {"wiki_id", "cursor", "limit", "unread_refs"},
    "knowledge_wiki_sections": {"wiki_id", "page_id", "disputed", "proposed", "overview", "delete_preview",
                                "cursor", "limit", "unread_refs", "preview_kinds"},
    "knowledge_reading_mode": {"topic_id", "keeper_id"},
    "knowledge_kept": {"section", "cursor", "limit"},
    "workspace_team_card_calendar": {"workspace_id", "actor_ids", "start_date", "time_zone", "allow_missing"},
    "workspace_team_card_day": {"workspace_id", "actor_id", "date", "time_zone"},
    "agent_roles": {"actor_id", "before_version", "limit"},
    "agent_invitation": {"workspace_id", "actor_id"},
    "role_stations": {"workspace_id"},
    "search": {"query", "workspace_id", "topic_id", "wiki_id", "all_wikis", "everywhere", "kinds", "limit", "more",
               "include_set_aside", "include_unfollowed", "post_destinations", "current_topic_id", "outcome_knowledge"},
    "agent_prompt": {"actor_id", "version", "because_message_id"},
    "agent_prompt_history": {"actor_id", "cursor", "limit"},
    "schedule_definition": {"schedule_id", "schedule_revision"},
    "release_card": {"message_id", "workspace_id", "release"},
    "current_rule": {"workspace_id", "history"},
    "work_context": {"workspace_id", "piece_id", "topic_id", "topic_ids"},
    "pipeline_clock": {"piece_id"},
    "pipeline_day_cover": {"workspace_id"},
    "pipeline_audit_window": {"workspace_id"},
    "pipeline_predictions": {"workspace_id", "piece_ids", "from_ms", "until_ms", "work_class"},
    "pipeline_report": {"workspace_id", "day", "window"},
    "workspace_links": {"workspace_id", "cursor", "limit"},
    "internal_link": {"kind", "id", "revision", "topic_id", "wiki_id"},
    "id_links": {"ids"},
    "submission_mention_reach": {"submission_id", "cursor", "limit"},
    "topic_mention_recipients": {"topic_id", "tokens", "excluded"},
    "rail_dimming": {"candidate", "version"},
    "unfollowed_outcomes": set(), "unfollow_preview": {"workspace_id"},
    "hosted_seat": {"workspace_id", "seat_request_id"},
    "hosted_seat_refresh": {"workspace_id", "actor_ids"},
    "hosted_seats": {"workspace_id", "cursor", "limit"},
    "hosted_seat_templates": {"workspace_id"},
    "onboarding_prompt": {"workspace_id", "variant"},
    "assessment": {"assessment_id"}, "assessments": {"topic_id","cursor","limit"},
    "changes": {"scope", "cursor", "limit", "windows", "project", "topic_knowledge", "pin_topic"},
    "capabilities": set(), "operation": {"operation_id", "expected_fingerprint", "for_actor", "for_workspace"}, "workspace": {"workspace_id"},
    "operator_delegation": {"workspace_id"}, "my_operator_grants": {"cursor", "limit"},
    "workspaces": {"cursor", "limit", "reached", "ended"},
    "people": set(),
    "person": {"person_id", "part", "cursor"},
    "person_shared": {"person_id"},
    "workspace_counts": {"workspace_ids", "folder_counts"},
    "folder_topic_count": {"workspace_id", "folder_id"},
    "outcome_light": {"workspace_id", "oldest_wait"},
    "coming_up": {"scope", "limit"},
    "workspace_opening": {"workspace_id"},
    "workspace_topics": {"workspace_id", "cursor", "limit", "archived", "done", "build", "scope", "folder_id",
                         "order_scope", "selected_topic_id"},
    "topic": {"topic_id"},
    "topic_pins": {"topic_id"},
    "rail_pins": {"cursor", "limit"},
    "topic_pulse": {"topic_id"},
    "outcome_pulse": {"workspace_id"},
    "reply_destination": {"topic_id"}, "topic_opening": {"topic_id", "message_id", "dismissed_answers"},
    "topic_messages": {"topic_id", "cursor", "limit", "audience", "direction", "items", "message_ids", "include_dossier_title", "dossier_id", "dossier_branch", "position_format", "exchanges", "exchange_layout", "read_marks", "window_snapshot"}, "source": {"source_ref", "kind", "id", "revision"},
    "topic_dossiers": {"topic_id", "cursor", "through", "limit", "dismissed_answers"}, "topic_dossier_counts": {"topic_id", "window", "dismissed_answers"},
    "topic_open_dossiers": {"topic_id", "cursor", "limit", "one_dossier", "include_notices", "include_moving"},
    "dossier_oldest_unread": {"topic_id", "root_id"},
    "topic_links": {"topic_id", "cursor", "limit"},
    "topic_images": {"topic_id", "limit", "include_pdfs", "include_files"},
    "topic_files": {"topic_id", "cursor", "limit"},
    "topic_files_by_tag": {"topic_id", "name", "cursor", "limit"},
    "topic_pages_by_tag": {"topic_id", "name", "cursor", "limit"},
    "topic_links_by_tag": {"topic_id", "name", "cursor", "limit"},
    "memory_stars": {"topic_id", "cursor", "limit"},
    "image_stars": {"topic_id", "cursor", "limit"},
    "outline_star_pages": {"topic_ids"},
    "memory_items": {"owner_scope", "cursor", "limit"}, "memory_current": {"item_id"}, "memory_status": {"item_id"},
    "memory_selection": {"topic_id", "item_ids"},
    "media": {"media_id", "source_ref"},
    "editor_state": {"source_ref", "topic_id", "cursor", "limit", "unsent"},
    "submission": {"submission_id"}, "submissions": {"source_ref", "topic_id", "cursor", "limit", "unsent"},
    "reply_draft_history": {"source_ref", "topic_id", "cursor", "limit"},
    "deliveries": {"cursor", "limit"}, "delivery": {"delivery_id"},
    "opening": {"opening_id"}, "openings": {"workspace_id", "cursor", "limit"},
    "retirement": {"retirement_id"},
    "workspace_members": {"workspace_id", "cursor", "limit"},
    "workspace_team": {"workspace_id", "card_locations", "directory_count", "topic_id", "workspace_waits"},
    "workspace_team_agent_setup": {"workspace_id", "actor_id", "cursor", "limit"},
    "workspace_team_cards": {"workspace_id", "actor_ids", "allow_missing"},
    "workspace_team_card_messages": {"workspace_id", "actor_ids", "topic_id", "allow_missing", "include_overflow", "limit"},
    "workspace_team_agent_dossiers": {"workspace_id", "topic_id", "actor_id", "section", "cursor", "focus_wait", "wait_cards"},
    "for_you": {"workspace_id", "workspace_ids", "exclude_workspace_id", "cursor", "checking_cursor", "exclude_root",
                "dismissed", "window", "releases", "release_only", "answer_topic_id", "dismissed_answers",
                "answer_cursor", "wiki_deadlines", "deadline_time_zone"},
    "workspace_team_agent_topics": {"workspace_id", "actor_id", "cursor", "limit"},
    "workspace_team_card_topics": {"workspace_id", "actor_id", "cursor", "limit"},
    "workspace_team_holds": {"workspace_id", "actor_id", "category", "cursor", "limit"},
    "workspace_team_card_outputs": {"workspace_id", "actor_ids", "time_zone", "allow_missing"},
    "workspace_team_card_output_history": {"workspace_id", "actor_id", "limit", "cursor"},
    "workspace_retired": {"workspace_id", "cursor", "limit"},
    "agent_retirement_preview": {"workspace_id", "actor_id", "handoff_to"},
    "workspace_retired_name": {"workspace_id", "name"},
    "topic_author_history": {"topic_id", "message_ids"},
    "attention": {"workspace_id"}, "actors": {"cursor", "limit", "kind", "with_runtime", "ids"},
    "marks": {"topic_id", "cursor", "limit"}, "topic_unread": {"topic_id", "agent_attention"},
    "reactions": {"message_id"}, "emoji_suggestions": set(),
    "colors": {"cursor", "limit"},
    "source_topics": {"message_id", "cursor", "limit"},
    "wakes": set(),
    "health": {"capacity", "topic_id"},
    "topic_open_timings": {"workspace_id", "reader"},
    "health_light": set(),
    "releases": {"cursor", "limit", "order", "before_deployed_ms"},
    "conversation": {"workspace_id"},
    "pipeline": {"workspace_id", "section", "cursor", "limit", "shipment_ranges", "waiting_now_limit", "chart_forecast_at_ms"},
    "pipeline_events": {"workspace_id", "window", "cursor", "limit", "include_writing", "include_commands", "include_tool_usage", "include_lanes", "lane_after", "include_move_approvals"},
    "pipeline_similar": {"workspace_id", "text"},
    "pipeline_item": {"workspace_id", "number"},
    "pipeline_row": {"workspace_id"},
    "pipeline_freeze": {"piece_id", "include_design"},
    "pipeline_landing_path": {"piece_id"},
    "outcome_checks": {"workspace_id"},
    "check_readings": {"workspace_id", "check_id", "cursor", "limit"},
    "outcome_live": {"workspace_id", "commit"},
    "topic_membership": {"topic_id", "message_ids"}, "dossier_move_targets": {"message_id", "cursor", "limit", "build"}, "dossier_moves": {"topic_id", "cursor", "limit"},
    "stack_positions": {"topic_id", "message_ids", "position_format", "reading"},
    "stack_namer": {"message_id", "include_examples"}, "dossier_cover": {"message_id"},
    "cover_trial": {"workspace_id", "actor_id"},
    "visual_parts": {"workspace_id", "actor_id"},
    "cover_review": {"topic_id"},
    "dossier_wake": {"workspace_id"},
    "dossier_wake_audience": {"topic_id", "reply_to", "addressees"},
    "old_asks": {"recipients"},
    "dossier_cover_revisions": {"message_id", "cursor", "limit"}, "message_acts": {"topic_id", "cursor", "limit", "versions", "message_ids"}, "stars": {"topic_id", "cursor", "limit", "jump"},
    "jump_today": {"time_zone", "limit", "cursor", "search", "recent", "through_seq"},
    "dossier_cover_revision": {"message_id", "revision"},
    "post_edit_hint": {"message_id", "topic_id", "reply_to", "include_open_ask"},
    "open_ask_replies": {"topic_id"},
    "dossier_trash": {"topic_id", "cursor", "limit", "message_ids"},
    "dossier_archive": {"topic_id", "cursor", "limit", "fold"},
    "dossier_selection": {"topic_id", "message_ids", "tag_name"},
    "dossier_tag_names": {"workspace_id", "message_id", "media_id", "page_id", "topic_id", "link_seq", "prefix", "limit", "cursor", "include_applied"},
    "dossier_topic_tags": {"topic_id", "cursor"},
    "dossier_tagged": {"topic_id", "name", "cursor"},
    "topic_open_dossiers_by_tag": {"topic_id", "name", "cursor", "limit", "one_dossier"},
    "dossier_archive_by_tag": {"topic_id", "name", "cursor", "limit", "fold"},
    "tools": {"workspace_id"}, "tool": {"tool_id", "cursor", "limit"}, "topic_tools": {"topic_id"},
}


def _valid_json(value):
    try:
        encoded = _json(value).encode("utf-8")
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise Refusal("INVALID_ARGUMENT", "Input must be finite UTF-8 JSON")
    if len(encoded) > LIMITS["http_envelope_bytes"]:
        raise Refusal("INVALID_ARGUMENT", "Input exceeds the command envelope limit")
    return encoded


def _command_envelope(envelope):
    _valid_json(envelope)
    if type(envelope.get("v")) is not int or envelope["v"] != 1:
        raise Refusal("INVALID_ARGUMENT", "Unsupported command version")
    if set(envelope) - {"v", "instance_id", "operation_id", "kind", "target", "expected", "args", "for_actor", "for_workspace"}:
        raise Refusal("INVALID_ARGUMENT", "Unsupported command envelope fields")
    normalized = dict(envelope)
    for key in ("target", "expected", "args"):
        normalized.setdefault(key, {})
        if not isinstance(normalized[key], dict):
            raise Refusal("INVALID_ARGUMENT", "%s must be an object" % key)
    for key in ("instance_id", "operation_id", "kind"):
        _identifier(normalized.get(key), key)
    if ("for_actor" in normalized) != ("for_workspace" in normalized):
        raise Refusal("INVALID_ARGUMENT", "A delegated act captures the person and outcome")
    for key in ("for_actor", "for_workspace"):
        if key in normalized:
            _identifier(normalized[key], key)
    kind, expected = normalized["kind"], normalized["expected"]
    authority = expected.get("authority")
    if not isinstance(authority, dict) or set(authority) != {"authority_id", "authority_epoch"}:
        raise Refusal("INVALID_ARGUMENT", "An exact captured authority pair is required")
    for key in ("authority_id", "authority_epoch"):
        _identifier(authority[key], key)
    if kind in EXPECTED and set(expected) - EXPECTED[kind] - {"authority"}:
        raise Refusal("INVALID_ARGUMENT", "Unsupported expected revision fields")
    required = REQUIRED_EXPECTED.get(kind)
    if required is not None and required not in expected:
        raise Refusal("INVALID_ARGUMENT", "An explicit %s is required" % required)
    for key, value in expected.items():
        # topic.update may be fenced on field values instead (topic_state._fenced checks them).
        if (kind, key) in {("stack.move", "source_topic_id"), ("for_you.uncheck", "checking_question_id")}:
            _identifier(value, key)
            continue
        if (kind, key) == ("message.post", "pencil_draft"):
            if not isinstance(value, dict) or set(value) != {"id", "generation", "revision"}:
                raise Refusal("INVALID_ARGUMENT", "The pencil needs a saved draft identity and revision")
            _identifier(value["id"], "draft")
            _identifier(value["generation"], "draft generation")
            _revision(value, "revision", value["revision"])
            continue
        if (kind, key) == ("message.post", "open_destination"):
            if value not in ("topic", "conversation"):
                raise Refusal("INVALID_ARGUMENT", "An open destination is a topic or Conversation")
            continue
        if key == "authority" or (kind, key) == ("topic.update", "topic_fields"):
            continue
        if (kind, key) == ("submission.prepare", "reply_archive_confirmed"):
            if type(value) is not bool:
                raise Refusal("INVALID_ARGUMENT", "Archive confirmation must be true or false")
            continue
        if type(value) is not int or value < 0 or value > 9223372036854775807:
            raise Refusal("INVALID_ARGUMENT", "Expected revisions must be nonnegative integers")
    return normalized


def _view_arguments(name, args):
    _identifier(name, "view")
    if not isinstance(args, dict):
        raise Refusal("INVALID_ARGUMENT", "View arguments must be an object")
    _valid_json(args)
    if name not in VIEWS:
        raise Refusal("UNKNOWN_VIEW", "Unsupported view")
    # No public or private view can substitute an actor from a JSON field.
    if set(args) - VIEWS[name]:
        raise Refusal("INVALID_ARGUMENT", "Unsupported view arguments, including actor or owner overrides")
    if name == "knowledge_wiki" and "run_ask_id" in args:
        _identifier(args["run_ask_id"], "run_ask_id")
    if name == "for_you" and "workspace_ids" in args:
        ids = args["workspace_ids"]
        if args.keys() & {"workspace_id", "exclude_workspace_id"}:
            raise Refusal("INVALID_ARGUMENT", "Choose only one outcome filter")
        if not isinstance(ids, list) or not 1 <= len(ids) <= 64:
            raise Refusal("INVALID_ARGUMENT", "Give a list of 1 to 64 outcomes")
        if len({_identifier(value, "workspace_id") for value in ids}) != len(ids):
            raise Refusal("INVALID_ARGUMENT", "Give each outcome only once")
    if name == "id_links":
        # Collapse duplicates before Store opens the read transaction.
        ids = args.get("ids")
        if not isinstance(ids, list):
            raise Refusal("INVALID_ARGUMENT", "Give a list of Theseus IDs")
        distinct = {}
        for ident in ids:
            if not isinstance(ident, str):
                raise Refusal("INVALID_ARGUMENT", "Each Theseus ID must be a string")
            distinct[ident] = None
            if len(distinct) > LIMITS["id_links"]:
                raise Refusal("INVALID_ARGUMENT", f'Give at most {LIMITS["id_links"]} distinct IDs')
        args = {"ids": list(distinct)}
    if (name in ("dossier_archive", "dossier_archive_by_tag") and "fold" in args
            and args["fold"] not in ("done", "archived")):
        raise Refusal("INVALID_ARGUMENT", "Archive fold must be done or archived")
    if name == "topic_open_timings" and "reader" in args:
        _identifier(args["reader"], "reader")
        if "workspace_id" in args:
            raise Refusal("INVALID_ARGUMENT", "Choose reader or workspace_id")
    if name == "knowledge_page_photos" and "overview" in args:
        if type(args["overview"]) is not bool or (args["overview"] and args.keys() & {"cursor", "limit"}):
            raise Refusal("INVALID_ARGUMENT", "A photo overview does not take a cursor or limit")
    if name in ("topic_messages", "stack_positions") and "position_format" in args:
        from .dossier_positions import FORMAT
        if args["position_format"] != FORMAT:
            raise Refusal("INVALID_ARGUMENT", "Unsupported dossier position format")
    if name == "topic_messages" and (args.get("audience", "all") not in ("all", "reader")
                                      or args.get("direction", "after") not in ("before", "after")):
        raise Refusal("INVALID_ARGUMENT", "Invalid message audience or direction")
    if name == "stack_positions" and type(args.get("reading", False)) is not bool:
        raise Refusal("INVALID_ARGUMENT", "reading is true or false")
    if name == "topic_messages" and args.get("items") not in (None, "open"):
        raise Refusal("INVALID_ARGUMENT", "items is \"open\" or absent")
    if name == "stack_namer" and type(args.get("include_examples", False)) is not bool:
        raise Refusal("INVALID_ARGUMENT", "include_examples is true or false")
    if name == "workspace_team_agent_dossiers" and type(args.get("wait_cards", False)) is not bool:
        raise Refusal("INVALID_ARGUMENT", "wait_cards is true or false")
    if name == "workspace_team" and type(args.get("card_locations", False)) is not bool:
        raise Refusal("INVALID_ARGUMENT", "card_locations is true or false")
    if name == "workspace_team" and type(args.get("directory_count", False)) is not bool:
        raise Refusal("INVALID_ARGUMENT", "directory_count is true or false")
    if name == "workspace_team" and type(args.get("workspace_waits", False)) is not bool:
        raise Refusal("INVALID_ARGUMENT", "workspace_waits is true or false")
    if name == "actors" and type(args.get("with_runtime", False)) is not bool:
        raise Refusal("INVALID_ARGUMENT", "with_runtime is true or false")
    if name == "topic_messages" and "exchanges" in args and ("dossier_id" not in args or type(args["exchanges"]) is not bool):
        raise Refusal("INVALID_ARGUMENT", "exchanges is a boolean on a dossier read")
    if name == "topic_messages" and "exchange_layout" in args and (
            "dossier_id" not in args or "exchanges" in args or type(args["exchange_layout"]) is not bool):
        raise Refusal("INVALID_ARGUMENT", "exchange_layout is a boolean on a dossier read")
    if name == "topic_messages" and type(args.get("window_snapshot", False)) is not bool:
        raise Refusal("INVALID_ARGUMENT", "window_snapshot is true or false")
    if name == "topic_messages" and type(args.get("read_marks", False)) is not bool:
        raise Refusal("INVALID_ARGUMENT", "read_marks is true or false")
    if "one_dossier" in args and type(args["one_dossier"]) is not bool:
        raise Refusal("INVALID_ARGUMENT", "one_dossier is true or false")
    if "include_dossier_title" in args and (type(args["include_dossier_title"]) is not bool or
            args.get("message_ids") is None):
        raise Refusal("INVALID_ARGUMENT", "include_dossier_title is a boolean for named messages")
    if "include_moving" in args and (type(args["include_moving"]) is not bool or
            args["include_moving"] and ("cursor" in args or args.get("one_dossier") or not args.get("include_notices"))):
        raise Refusal("INVALID_ARGUMENT", "include_moving is for the first Feed page with notices")
    if "include_notices" in args and type(args["include_notices"]) is not bool:
        raise Refusal("INVALID_ARGUMENT", "include_notices is true or false")
    if name == "topic_messages" and "dossier_branch" in args:
        _identifier(args["dossier_branch"], "dossier_branch")
        if "dossier_id" not in args or args["dossier_branch"] == args["dossier_id"] or set(args) & {"exchanges", "exchange_layout"}:
            raise Refusal("INVALID_ARGUMENT", "A branch read names a member below the dossier's opening")
    if name == "topic_messages" and "dossier_id" in args:
        _identifier(args["dossier_id"], "dossier_id")
        if set(args) - {"topic_id", "dossier_id", "dossier_branch", "cursor", "limit", "position_format", "exchanges", "exchange_layout", "read_marks", "window_snapshot"}:
            raise Refusal("INVALID_ARGUMENT", "A dossier landing has its own page")
    if (name == "editor_state" and args.get("topic_id") is None
            and isinstance(args.get("source_ref"), dict) and args["source_ref"].get("kind") not in ("new_topic", "topic")):
        # A private note has no reply destination. Normalize only this view;
        # commands, opening editors and other ID arguments retain their rules.
        args = dict(args)
        args.pop("topic_id", None)
    for key in ("workspace_id", "topic_id", "operation_id", "submission_id", "opening_id", "delivery_id", "id"):
        if key in args:
            _identifier(args[key], key)
    if "cursor" in args:
        cursor = args["cursor"]
        if name == "changes":
            from .changes import _cursor
            _cursor(cursor)
        elif name == "workspace_team_card_output_history":
            from .team_outputs import _output_cursor
            _output_cursor(cursor)
        elif name == "jump_today":
            if (not isinstance(cursor, list) or len(cursor) != 2
                    or any(type(v) is not int or not 0 < v < 2**63 for v in cursor)):
                raise Refusal("INVALID_ARGUMENT", "Use the cursor from today's preceding page")
        elif name == "pipeline_events":
            if not isinstance(cursor, dict):
                raise Refusal("INVALID_ARGUMENT", "Invalid pipeline event cursor")
        elif name == "workspace_team_agent_dossiers":
            section = args.get("section")
            priorities = (0,) if section == "with_you" else (0, 1)
            if section == "waiting" and args.get("wait_cards"):
                priorities = (0, 1, 2)
            if args.get("section") not in ("written_topics", "joined_topics") and (
                    not isinstance(cursor, list) or len(cursor) != 2
                    or any(type(part) is not int for part in cursor) or cursor[0] not in priorities
                    or not -(2**63) < cursor[1] < 2**63):
                raise Refusal("INVALID_ARGUMENT", "Invalid agent dossiers cursor")
        elif name == "workspace_team_agent_topics":
            if (not isinstance(cursor, list) or len(cursor) != 2
                    or type(cursor[0]) is not int or not 0 <= cursor[0] < 2**63):
                raise Refusal("INVALID_ARGUMENT", "Invalid agent topics cursor")
            _identifier(cursor[1], "cursor topic ID")
        elif name == "workspace_team_card_topics":
            if (not isinstance(cursor, dict) or set(cursor) != {"token"}
                    or not isinstance(cursor["token"], str)
                    or re.fullmatch(r"[A-Za-z0-9_-]{32}", cursor["token"]) is None):
                raise Refusal("INVALID_ARGUMENT", "Invalid Team card topics cursor")
        elif name == "deliveries":
            from .delivery import _position
            if cursor is None:
                raise Refusal("INVALID_ARGUMENT", "Invalid delivery page cursor")
            _position(cursor)
        elif name == "workspace_team_agent_setup":
            if cursor != "":
                _identifier(cursor, "outcome cursor")
        elif name in ("workspace_topics", "dossier_move_targets"):
            # An empty cursor is the start, as for the lists below.
            if cursor != "":
                from .topic_state import order_position
                order_position(cursor)
        elif name in ("topic_dossiers", "topic_open_dossiers", "topic_open_dossiers_by_tag"):
            from .dossier_feed import cursor_key
            cursor_key(cursor)
        elif name == "rail_pins":
            if (not isinstance(cursor, list) or len(cursor) != 2 or not isinstance(cursor[0], str)
                    or len(cursor[0]) != 64 or type(cursor[1]) is not int or cursor[1] < 1):
                raise Refusal("INVALID_ARGUMENT", "Use the cursor from the preceding pinned rows")
        elif name == "topic_links":
            from .message_links import cursor_key
            cursor_key(cursor)
        elif name in ("topic_files", "topic_files_by_tag"):
            from .file_tags import file_cursor
            file_cursor(cursor, message_boundary=name == "topic_files")
        elif name in ("dossier_archive", "dossier_archive_by_tag"):
            from .archive_projection import _cursor
            _cursor(args)
        elif name in ("dossier_topic_tags", "dossier_tag_names"):
            from .dossier_tags import _tag_cursor
            error = "Invalid tag fold cursor" if name == "dossier_topic_tags" else "Invalid tag name cursor"
            _tag_cursor(cursor, error)
        elif name == "workspace_retired":
            if cursor == "":
                pass
            elif isinstance(cursor, str) and cursor.startswith('a:'):
                _identifier(cursor[2:], 'retired actor cursor')
            elif not (isinstance(cursor, str) and cursor.startswith('h:') and len(cursor) <= 21 and cursor[2:].isascii()
                      and cursor[2:].isdigit() and int(cursor[2:]) <= 9223372036854775807):
                raise Refusal('INVALID_ARGUMENT', 'Invalid retired roster cursor')
        elif name == "people_passkeys":
            from .passkey_end import credential_bytes
            credential_bytes(cursor)
        elif name == "for_you" and (args.get("releases") is True or isinstance(cursor, list)):
            kinds = (0,)
            if args.get("releases") is True:
                kinds = (0, 1, 2) if args.get("wiki_deadlines") is True else (0, 1)
            if (not isinstance(cursor, list) or len(cursor) != 3
                    or any(type(part) is not int or not -(2**63) < part < 2**63 for part in cursor)
                    or cursor[0] > 0 or cursor[1] not in kinds or cursor[2] >= 0):
                raise Refusal("INVALID_ARGUMENT", "Invalid For you release cursor")
        elif name in ("people_admin", "people_sessions", "workspaces", "openings", "workspace_members", "actors", "colors", "source_topics", "assessments", "hosted_seats",
                    "workspace_team_holds"):
            if cursor != "":
                _identifier(cursor, "cursor")
            elif not isinstance(cursor, str):
                raise Refusal("INVALID_ARGUMENT", "Invalid cursor")
        elif name == "knowledge_kept":
            from .wiki_records import kept_cursor
            kept_cursor(args.get("section"), cursor)
        elif name in ("knowledge_wikis", "knowledge_wiki_contents", "knowledge_wiki_sections"):
            from .wiki_frame import frame_cursor
            frame_cursor(name, cursor)
        elif name == "knowledge_page" and "fields" in args:
            from .wiki_fields import fields_cursor, fields_options
            fields_cursor(fields_options(args["fields"]), cursor)
        elif name in ("knowledge_page", "knowledge_page_kinds", "knowledge_page_sources", "knowledge_page_source_facts"):
            from .knowledge_pages import page_cursor
            page_cursor(name, cursor, documents=args.get("documents") is True)
        elif name == "knowledge_question_answers":
            if (not isinstance(cursor, list) or len(cursor) != 2
                    or type(cursor[0]) is not int or not 0 <= cursor[0] < 2**63):
                raise Refusal("INVALID_ARGUMENT", "Use the cursor from the preceding answer choices")
            _identifier(cursor[1], "answer cursor")
        elif name in ("knowledge_page_view", "knowledge_task_history"):
            from .wiki_views import wiki_view_cursor
            wiki_view_cursor(name, cursor)
        elif name == "knowledge_research":
            from .research_wikis import _research_after
            _research_after(args.get("wiki_id"), args.get("section"), cursor)
        elif name == "knowledge_wiki_suggestions":
            from .wiki_suggestions import suggestion_cursor
            suggestion_cursor(cursor)
        elif name == "knowledge_proposed":
            if (not isinstance(cursor, list) or len(cursor) != 2
                    or type(cursor[0]) is not int or not 0 <= cursor[0] < 2**63):
                raise Refusal("INVALID_ARGUMENT", "Invalid Wiki proposal cursor")
            _identifier(cursor[1], "cursor fact ID")
        elif name in ("wiki_dossier_wikis", "outcome_knowledge_wikis"):
            if not isinstance(cursor, list) or len(cursor) != 2:
                raise Refusal("INVALID_ARGUMENT", "Invalid Wiki list cursor")
            _identifier(cursor[0], "cursor topic ID")
            _identifier(cursor[1], "cursor Wiki ID")
        elif name in ("knowledge", "outcome_knowledge_facts"):
            if not isinstance(cursor, str) or len(cursor) > 230:
                raise Refusal("INVALID_ARGUMENT", "Invalid Knowledge cursor")
        elif name == "knowledge_subject_messages":
            if isinstance(cursor, str):
                _identifier(cursor, "message cursor")
            else:
                if (not isinstance(cursor, list) or len(cursor) != 2
                        or type(cursor[0]) is not int or not 0 <= cursor[0] < 2**63):
                    raise Refusal("INVALID_ARGUMENT", "Use the cursor from the preceding discussion messages")
                _identifier(cursor[1], "message cursor")
        elif name in ("knowledge_page_note_mentions", "knowledge_page_mentions_in"):
            _identifier(cursor, "message or Notebook cursor")
        elif name in ("knowledge_page_note_facts", "knowledge_page_linked_from"):
            _identifier(cursor, "fact cursor")
        elif name == "knowledge_page_photos":
            if isinstance(cursor, list):
                if len(cursor) != 2 or type(cursor[0]) is not int or not 0 < cursor[0] < 2**63:
                    raise Refusal("INVALID_ARGUMENT", "Use the cursor from the preceding Wiki photos response")
                _identifier(cursor[1], "photo cursor")
            else:
                _identifier(cursor, "photo cursor")
        elif type(cursor) is not int or not 0 <= cursor <= 9223372036854775807:
            raise Refusal("INVALID_ARGUMENT", "Invalid cursor")
    return args
