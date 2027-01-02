# Run one command line through the interactive editor without accepting it.
set -e
zmodload zsh/zpty
# Split the prompt below so the echoed setup command cannot match it.
zpty shell zsh -dfi
zpty -w shell '
  fpath=("${commands[pwebm]:A:h}/completions" $fpath)
  autoload -Uz compinit
  compinit -C
  COLUMNS=140 LINES=100 LISTMAX=0
  finish() { print -r -- "BUFFER=$BUFFER"; exit }
  zle -N finish
  bindkey "^G" finish
  PS1="READY"" >"
'
zpty -r shell reply '*READY >*'
zpty -w -n shell "$1"$'\t\x07'
while zpty -r shell reply; do
  print -rn -- "$reply"
done
