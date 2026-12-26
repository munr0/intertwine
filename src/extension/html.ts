/** The page in the view. Also used by `verify`, to draw the same page in a headless browser. */
export function pageHtml(source: { script: string; style: string; csp: string; nonce: string }): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${source.csp}; script-src 'nonce-${source.nonce}'">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<link rel="stylesheet" href="${source.style}">
	<title>Intertwine</title>
</head>
<body data-vscode-context='{"preventDefaultContextMenuItems": true}'>
	<div id="intertwine">
		<header hidden>
			<select id="branch" aria-label="Branch"></select>
			<span id="repo" ></span>
			<span id="note" role="status"></span>
			<button id="elsewhere" class="link"></button>
			<span id="stale" role="status"></span>
		</header>
		<div id="offer" hidden>
			<span>Put the Terminal beside the graph, to see it react as you type?</span>
			<button id="move">Move Terminal</button>
			<button id="stay" class="secondary">Not now</button>
		</div>
		<div id="empty" hidden>
			<p id="reason"></p>
			<button id="open">Open Repo</button>
		</div>
		<main id="scroll">
			<div id="canvas">
				<div id="rows" role="tree" aria-label="Commits"></div>
				<svg id="lines" aria-hidden="true"><g id="edges"></g><g id="dots"></g></svg>
			</div>
		</main>
		<div id="details" role="tooltip" hidden></div>
	</div>
	<script nonce="${source.nonce}" src="${source.script}"></script>
</body>
</html>`;
}
