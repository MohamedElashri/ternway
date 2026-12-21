"""Exercise directory history and bookmarks against the native SSH fixture."""
import os
import time

from native_page_layout_review import assert_layout, resize, set_text_size
from native_sidebar_review import painted_layout
from native_workspace_actions_review import press_key


def prepare(root):
    bin_dir = root / 'directory-test-bin'
    bin_dir.mkdir()
    code = bin_dir / 'code'
    code.write_text("#!/bin/sh\nprintf '%s\\000' \"$@\" > \"$TERNWAY_QA_CODE_ARGS\"\n")
    code.chmod(0o700)
    os.environ['PATH'] = str(bin_dir) + os.pathsep + os.environ.get('PATH', '')
    os.environ['TERNWAY_QA_CODE_ARGS'] = str(root / 'code-arguments')


def review_workspace(h, server_id):
    click, wait, read, invoke = (h[key] for key in ('click', 'wait', 'read', 'invoke'))
    h['select_server_view']('terminal')
    session_id = read("return document.querySelector('.term-tab.active')?.dataset.terminalTab;")
    assert session_id
    click('[data-action="workspace-home"]')
    wait(lambda: h['shown']('[data-field="hosts-search"]'), 'Hosts can open while SSH is live')
    click(f'.host-card-actions[data-library-host="{server_id}"]')
    click(f'[data-action="library-host-files"][data-library-host="{server_id}"]')
    wait(lambda: h['shown']('.dock-files .terminal-dock') and h['shown']('.files-panes .local-files'), 'live SSH and both file panes share the workspace')
    assert read("return document.querySelector('.term-tab.active')?.dataset.terminalTab;") == session_id
    click('.workspace-nav [data-view="files"]')
    wait(lambda: h['shown']('.file-name-button[data-file-path="/qa-files"]'), 'expanded file browser')
    click('.file-name-button[data-file-path="/qa-files"]')
    click('.file-name-button[data-file-edit="/qa-files/renamed.txt"]')
    wait(lambda: h['shown']('.file-editor'), 'remote editor opens in a tab')
    h['type_into']('.file-editor textarea', 'saved in editor')
    click('.file-editor button[type="submit"]')
    wait(lambda: invoke('read_remote_file', serverId=server_id, path='/qa-files/renamed.txt') == 'saved in editor', 'editor save reaches SFTP server')
    invoke('write_remote_file', serverId=server_id, path='/qa-files/renamed.txt', content='outside edit')
    h['type_into']('.file-editor textarea', 'editor conflict')
    click('.file-editor button[type="submit"]')
    wait(lambda: read("return document.querySelector('.file-editor [role=alert]')?.textContent.includes('remote file changed');"), 'editor detects a changed remote file')
    assert invoke('read_remote_file', serverId=server_id, path='/qa-files/renamed.txt') == 'outside edit'
    click('[data-action="editor-review-remote"]')
    wait(lambda: read("return document.querySelector('#editor-reviewed-content')?.value === 'outside edit';"), 'review shows the latest server version')
    assert read("return document.querySelector('#file-editor-content').value;") == 'editor conflict'
    rect = h['request']('GET', f"/session/{h['session']}/window/rect")
    resize(h, 850, 640)
    set_text_size(h, '130')
    click('.workspace-nav [data-action="dock-files"]')
    painted_layout(h, lambda: h['shown']('.dock-main .editor-review'), 'editor review appears in the narrow dock')
    assert_layout(h, '.dock-main', 'editor-conflict')
    click('.dock-main [data-action="file-browser-tab"]')
    wait(lambda: h['shown']('.dock-main [data-file-drop]'), 'Files tab opens in the narrow dock')
    file_actions = '.dock-main [aria-label="Actions for renamed.txt"]'
    assert h['execute']("""
        const action = document.querySelector(arguments[0]);
        action.closest('tr').scrollIntoView({ block: 'center', inline: 'start' });
        const table = action.closest('.table-scroll');
        table.scrollLeft = 0;
        const box = action.getBoundingClientRect();
        return table.scrollWidth > table.clientWidth &&
            action.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    """, file_actions), 'remote row actions stay on screen before horizontal scrolling'
    click(file_actions)
    wait(lambda: h['shown']('.workspace-menu [data-file-edit="/qa-files/renamed.txt"]'), 'visible row menu opens')
    # In a short dock the open menu can cover the editor tab. Dismiss it the
    # same way a user would after inspecting the row actions.
    press_key(h, '\ue00c')
    assert not h['shown']('.workspace-menu')
    assert read("return document.activeElement.matches(arguments[0]);", file_actions), 'Escape returns focus to the row actions button'
    click('.dock-main [data-action="file-editor-tab"]')
    wait(lambda: read("return document.querySelector('.dock-main #file-editor-content')?.value === 'editor conflict'"),
         'editor tab restores the conflict draft in the narrow dock')
    h['check']('remote row actions and file editor conflict controls stay reachable in a narrow dock with enlarged text')
    click('.workspace-nav [data-view="files"]')
    set_text_size(h, '100')
    resize(h, rect['width'], rect['height'])
    click('[data-action="editor-resolve-review"][data-editor-choice="keep"]')
    invoke('write_remote_file', serverId=server_id, path='/qa-files/renamed.txt', content='another outside edit')
    click('.file-editor button[type="submit"]')
    wait(lambda: read("return document.querySelector('.file-editor [role=alert]')?.textContent.includes('remote file changed');"), 'reviewed revision still protects a later server edit')
    click('[data-action="editor-review-remote"]')
    wait(lambda: read("return document.querySelector('#editor-reviewed-content')?.value === 'another outside edit';"), 'review can be refreshed')
    click('[data-action="editor-resolve-review"][data-editor-choice="keep"]')
    click('.file-editor button[type="submit"]')
    wait(lambda: invoke('read_remote_file', serverId=server_id, path='/qa-files/renamed.txt') == 'editor conflict', 'reviewed draft can be saved explicitly')
    h['type_into']('.file-editor textarea', 'discard this draft')
    click('.file-tab [data-action="close-editor"]')
    click('[data-action="accept-app-dialog"]')
    invoke('write_remote_file', serverId=server_id, path='/qa-files/renamed.txt', content='outside edit')

    source = h['root'] / 'sync-source'
    source.mkdir()
    (source / 'new.txt').write_text('new content')
    (source / 'same.txt').write_text('identical')
    folder = h['fixture_root'] / 'files' / 'qa-files'
    (folder / 'same.txt').write_text('identical')
    (source / 'blocked').mkdir()
    (source / 'blocked' / 'nested.txt').write_text('source file')
    (folder / 'blocked').write_text('occupied')
    (source / '.ternway-download-9d8b7134-ac07-4245-a8d0-567881ad9278.part').write_text('incomplete transfer')
    plan = invoke('preview_folder_sync', serverId=server_id, source=str(source), destination='/qa-files')
    assert plan['unchanged'] == 1
    assert plan['skipped'] == 1
    assert [entry['relative'] for entry in plan['entries']] == ['new.txt']
    assert 'renamed.txt' in plan['remoteOnly']
    assert invoke('enqueue_folder_sync', plan=plan) == 1
    job = next(item for item in invoke('list_transfer_jobs') if item['localPath'] == str(source / 'new.txt'))
    invoke('run_transfer_job', id=job['id'])
    assert (folder / 'new.txt').read_text() == 'new content'
    assert (folder / 'renamed.txt').read_text() == 'outside edit'
    assert (folder / 'blocked').read_text() == 'occupied'
    (folder / 'blocked').unlink()
    (source / 'local-only.txt').write_text('kept locally')
    (source / 'same.txt').write_text('the local copy')
    (folder / 'pull-new.txt').write_text('from server')
    pull = invoke('preview_folder_sync', serverId=server_id, source=str(source), destination='/qa-files', direction='pull')
    assert pull['direction'] == 'pull'
    assert 'local-only.txt' in pull['remoteOnly']
    assert all('.ternway-' not in path for path in pull['remoteOnly'])
    assert [entry['relative'] for entry in pull['entries']] == ['pull-new.txt', 'renamed.txt', 'same.txt']
    assert invoke('enqueue_folder_sync', plan=pull) == 3
    for download in invoke('list_transfer_jobs'):
        if download['direction'] == 'download' and download['localPath'] in [str(source / entry['relative']) for entry in pull['entries']]:
            invoke('run_transfer_job', id=download['id'])
            invoke('transfer_job_action', id=download['id'], action='forget')
    assert (source / 'pull-new.txt').read_text() == 'from server'
    assert (source / 'local-only.txt').read_text() == 'kept locally'
    assert (source / 'same.txt').read_text() == 'identical'
    (folder / 'renamed.txt').write_text('Real SFTP fixture: λ 漢字\n')
    (folder / 'new.txt').unlink()
    (folder / 'same.txt').unlink()
    (folder / 'pull-new.txt').unlink()
    invoke('transfer_job_action', id=job['id'], action='forget')
    click('.remote-files .breadcrumbs [data-file-path="/"]')
    wait(lambda: h['shown']('.file-name-button[data-file-path="/qa-files"]'), 'returned to the remote root')
    h['check']('Hosts preserves live SSH panes, Files docks beside the terminal, the editor protects concurrent edits, and folder sync works in both directions')


def run(h, server_id):
    click, wait, read, invoke = (h[key] for key in ('click', 'wait', 'read', 'invoke'))
    path = "/qa-files/space 'λ'.dir"
    directory = h['fixture_root'] / 'files' / path.lstrip('/')
    directory.mkdir()
    (directory / 'directory-marker.txt').write_text('fixture')

    def at(expected):
        return read("return document.querySelector('[data-table-path]')?.dataset.tablePath===arguments[0];", expected)

    def visit(action, expected):
        click(f'[data-action="{action}"]')
        wait(lambda: at(expected), f'{action} reaches {expected}')

    def directory_action(action, value):
        click('[aria-label="Directory actions"]')
        click(f'.workspace-menu [data-action="{action}"]')
        if value is not None:
            h['type_into']('[data-form="input-prompt"] [name="value"]', value)
        click('[data-form="input-prompt"] button[type="submit"]')

    wait(lambda: at('/'), 'root SFTP listing')
    click('.remote-files [aria-label="Go to remote folder"]')
    h['type_into']('[data-form="input-prompt"] [name="value"]', path)
    click('[data-form="input-prompt"] button[type="submit"]')
    wait(lambda: at(path), 'Go to Path opens a remote folder with spaces and Unicode')
    assert h['shown']('.file-name-button[data-file-edit$="/directory-marker.txt"]')
    directory_action('bookmark-directory', 'Fixture bookmark')
    wait(lambda: invoke('list_directory_bookmarks', serverId=server_id) == [
        {'path': path, 'label': 'Fixture bookmark'}], 'bookmark saved in backend')
    directory_action('bookmark-directory', 'Renamed fixture bookmark')
    wait(lambda: invoke('list_directory_bookmarks', serverId=server_id) == [
        {'path': path, 'label': 'Renamed fixture bookmark'}], 'bookmark rename persisted')

    start = time.monotonic()
    for _ in range(8):
        visit('file-back', '/')
        visit('file-forward', path)
    duration = time.monotonic() - start
    visit('file-back', '/')
    directory_action('go-to-directory', '/missing-fixture-directory')
    wait(lambda: read("return document.body.textContent.includes('Could not list /missing-fixture-directory');"),
         'failed SFTP visit reports its error')
    assert at('/')
    visit('file-forward', path)
    visit('file-back', '/')
    click('[aria-label="Directory actions"]')
    click('.workspace-menu [title="/qa-files/space \'λ\'.dir"]')
    wait(lambda: at(path), 'renamed bookmark reopens the directory')
    directory_action('remove-directory-bookmark', None)
    wait(lambda: invoke('list_directory_bookmarks', serverId=server_id) == [], 'bookmark removed')

    # Use a disposable saved route to exercise process launch without opening an editor window.
    profile = invoke('save_server', draft={
        'name': 'QA VS Code launch', 'host': 'qa-vscode.example.invalid', 'username': 'qa', 'port': 22
    })['server']
    try:
        invoke('open_remote_directory_in_vscode', serverId=profile['id'], path=path)
        received = h['root'] / 'code-arguments'
        expected = ['--remote', 'ssh-remote+qa@qa-vscode.example.invalid', path + '/', '']
        wait(lambda: received.exists() and received.read_bytes().decode().split('\0') == expected,
             'VS Code process receives the destination and directory as separate arguments')
    finally:
        invoke('delete_server', serverId=profile['id'])

    click('.breadcrumbs [data-file-path="/"]')
    wait(lambda: at('/'), 'back at root for subsequent Files checks')
    # Later smoke checks expect /qa-files to contain only their original fixture file.
    (directory / 'directory-marker.txt').unlink()
    directory.rmdir()
    h['check'](f'native directory history, bookmark CRUD and editor launch over SSH ({duration:.2f}s for 16 visits)')
