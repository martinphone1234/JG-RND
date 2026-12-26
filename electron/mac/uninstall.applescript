-- "Uninstall RND Editor": moves the app, and only if asked the library and presets, to the Trash.
-- For tests: osascript uninstall.applescript keep|delete <app> <data folder>
use framework "Foundation"
use scripting additions

property bundleId : "local.rnd-editor"

on run arguments
	set appPath to "/Applications/RND Editor.app"
	set dataPath to (POSIX path of (path to home folder)) & "Library/Application Support/RND Editor"
	if class of arguments is list and (count of arguments) is 3 then
		return uninstall(item 2 of arguments, item 3 of arguments, item 1 of arguments is "delete", false)
	end if

	set hasApp to exists_(appPath)
	set hasData to exists_(dataPath)
	if not hasApp and not hasData then
		display dialog "RND Editor is not installed in the Applications folder." with title "Uninstall RND Editor" buttons {"OK"} default button 1 with icon note
		return
	end if
	set explanation to "This moves RND Editor to the Trash. It does not change your RND or its firmware." & return & return & "Your patch library and presets can stay on this Mac, ready for the next time you install the app."
	try
		set answer to button returned of (display dialog explanation with title "Uninstall RND Editor" buttons {"Cancel", "Also Remove Library", "Keep Library"} default button "Keep Library" cancel button "Cancel" with icon caution)
		if answer is "Also Remove Library" then
			display dialog "Remove your patch library and presets too?" & return & return & "They go to the Trash and are lost once you empty it. If you want a copy, cancel and use EXPORT PATCHES in the editor first. That copy does not include presets." with title "Uninstall RND Editor" buttons {"Cancel", "Remove"} default button "Cancel" cancel button "Cancel" with icon stop
		end if
	on error number -128
		return
	end try
	set problem to uninstall(appPath, dataPath, answer is "Also Remove Library", true)
	if problem is "" then
		display dialog "RND Editor has been moved to the Trash." with title "Uninstall RND Editor" buttons {"OK"} default button 1 with icon note
	else
		display dialog problem with title "Uninstall RND Editor" buttons {"OK"} default button 1 with icon stop
	end if
end run

on exists_(thePath)
	return (current application's NSFileManager's defaultManager()'s fileExistsAtPath:thePath) as boolean
end exists_

on moveToTrash(thePath)
	set theUrl to current application's NSURL's fileURLWithPath:thePath
	return (current application's NSFileManager's defaultManager()'s trashItemAtURL:theUrl resultingItemURL:(missing value) |error|:(missing value)) as boolean
end moveToTrash

-- Returns what went wrong, or an empty text
on uninstall(appPath, dataPath, withData, quitApp)
	if exists_(appPath) then
		set theBundle to current application's NSBundle's bundleWithPath:appPath
		if theBundle is missing value or (theBundle's bundleIdentifier() as text) is not bundleId then return "The app at " & appPath & " is not this RND Editor, so nothing was removed."
		if quitApp then
			try
				do shell script "pkill -x 'RND Editor'; for i in 1 2 3 4 5 6 7 8 9 10; do pgrep -x 'RND Editor' >/dev/null || exit 0; sleep 0.5; done; exit 1"
			on error
				return "RND Editor is still open. Quit it and try again. Nothing was removed."
			end try
		end if
		if not moveToTrash(appPath) then return "macOS did not allow the app to be moved. Drag RND Editor from the Applications folder to the Trash instead. Your library has not been touched."
	end if
	if withData and exists_(dataPath) then
		if not moveToTrash(dataPath) then return "The app was removed, but the library could not be moved to the Trash. It is in " & dataPath
	end if
	return ""
end uninstall
