from __future__ import annotations

import test_media
import test_topic_images


class FileCarriers:
    begin = test_media.MediaCase.begin
    publish = test_media.MediaCase.publish
    ready = test_media.MediaCase.ready
    ready_image = test_topic_images.TopicImagesCase.ready

    def carrier(self, topic="t1", media="media-one", **args):
        return self.committed(self.command("message.post", dict(body="File carrier",
            attachments=[{"id": media}], **args), target={"topic_id": topic}))["message_id"]

    def other_topic(self):
        self.committed(self.command("opening.save", {
            "workspace_id": "w1", "topic_id": "second", "title": "Another", "participants": [],
            "body": "", "attachments": [],
        }, target={"opening_id": "open-second"}, expected={"opening_revision": 0}))
        self.committed(self.command("opening.publish", target={"opening_id": "open-second"},
                                    expected={"opening_revision": 1}))


class SearchResources:
    def ready(self, identity, name):
        png = (test_topic_images.MEDIA / 'one.png').read_bytes()
        test_topic_images.TopicImagesCase.ready(self, identity, name, data=png)

    def link(self, url, title, *, removed=False):
        return self.committed(self.command('workspace.link_set', {'url': url, 'title': title, 'removed': removed},
                                           {'workspace_id': 'w1'}, {'link_revision': 0}))['link']['seq']

    def another_topic(self, workspace='w1'):
        source = {'kind': 'new_topic', 'id': 'second-notes', 'workspace_id': workspace}
        self.committed(self.save_draft('second-draft', source, 't2', 'Notebook follow-up',
                                      opening={'workspace_id': workspace, 'title': 'Second topic',
                                               'participants': ['agent-a']}))
        self.committed(self.prepare('second-draft', 't2', submission='second-send', send_op='second-send'))
        self.committed(self.command('topic.create_and_send', {'submission_id': 'second-send'},
                                    {'topic_id': 't2'}, op='second-send'))
