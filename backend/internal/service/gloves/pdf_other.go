//go:build !unix

package gloves

import "os/exec"

// killGroup — групп процессов нет: при отмене завершается только запущенный процесс.
func killGroup(*exec.Cmd) {}
