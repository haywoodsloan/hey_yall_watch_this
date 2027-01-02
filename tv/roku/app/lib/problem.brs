' An error the app caught, as a line for the screen: what went wrong, and the functions and
' lines it went wrong in. A Roku shows a developer's computer more, but the first Roku to
' run this has none attached.
function Problem(problem as dynamic) as string
    text = "an error"
    if GetInterface(problem, "ifAssociativeArray") = invalid then return text
    if GetInterface(problem.message, "ifString") <> invalid then text = problem.message
    if GetInterface(problem.backtrace, "ifArray") = invalid then return text
    places = ""
    count = problem.backtrace.Count()
    for i = 0 to count - 1
        frame = problem.backtrace[i]
        ' Three from each end: which end the error is at is the Roku's to say.
        if (i < 3 or i >= count - 3) and GetInterface(frame, "ifAssociativeArray") <> invalid then
            name = ""
            if GetInterface(frame["function"], "ifString") <> invalid then name = frame["function"].Split("(")[0]
            if frame.line_number <> invalid then name = name + " line " + frame.line_number.ToStr()
            if places <> "" then places = places + ", "
            places = places + name
        end if
    end for
    if places <> "" then text = text + " (" + places + ")"
    return text
end function
