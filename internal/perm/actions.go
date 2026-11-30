package perm

// Actions named in roles.json. Code refers to an action only through these
// constants (manage-role-* are derived with ManageRoleAction); a test keeps
// the list and roles.json in step.
const (
	SeeManuscript            = "see-manuscript"
	SeeOutline               = "see-outline"
	SeeStatistics            = "see-statistics"
	SeeOthersNotes           = "see-others-notes"
	SeeOthersEdits           = "see-others-edits"
	SeeMarkers               = "see-markers"
	SeeAttention             = "see-attention"
	ManageManuscript         = "manage-manuscript"
	ManageOthersNotes        = "manage-others-notes"
	ManageSuggestions        = "manage-suggestions"
	CommitAndPushSuggestions = "commit-and-push-suggestions"
	AwardPoints              = "award-points"
)

// AllActions lists the constants above (not the derived manage-role-*).
var AllActions = []string{
	SeeManuscript, SeeOutline, SeeStatistics, SeeOthersNotes, SeeOthersEdits,
	SeeMarkers, SeeAttention, ManageManuscript, ManageOthersNotes,
	ManageSuggestions, CommitAndPushSuggestions, AwardPoints,
}
