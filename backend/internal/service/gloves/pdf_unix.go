//go:build unix

package gloves

import (
	"os/exec"
	"syscall"
)

// killGroup — при отмене завершать всю группу процессов: soffice запускает дочерний soffice.bin.
func killGroup(command *exec.Cmd) {
	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	command.Cancel = func() error { return syscall.Kill(-command.Process.Pid, syscall.SIGKILL) }
}
