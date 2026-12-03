"""Exercise directory history and bookmarks against the native SSH fixture."""
import os
import time


def prepare(root):
    bin_dir = root / 'directory-test-bin'
    bin_dir.mkdir()
    code = bin_dir / 'code'
    code.write_text("#!/bin/sh\nprintf '%s\\000' \"$@\" > \"$TERNWAY_QA_CODE_ARGS\"\n")
    code.chmod(0o700)
    os.environ['PATH'] = str(bin_dir) + os.pathsep + os.environ.get('PATH', '')
    os.environ['TERNWAY_QA_CODE_ARGS'] = str(root / 'code-arguments')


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
    directory_action('go-to-directory', path)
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
